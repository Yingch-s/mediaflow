import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { expect, test, type APIRequestContext } from '@playwright/test'
import type { MediaJobStatus } from '../src/api'
import { checked, login, playback, register, uploadSource } from './feed-fixtures'
import { fixture, minioOrigin, password } from './settings'

function getJob(request: APIRequestContext, auth: Record<string, string>, videoId: string) {
  return request.get(`/api/v1/videos/${videoId}/processing`, { headers: auth })
    .then(checked<MediaJobStatus>)
}

const docker = (...args: string[]) => execFileSync('docker', args, { windowsHide: true, encoding: 'utf8', timeout: 60_000 }).trim()
const broker = 'mediaflow-release-test-kafka-1'

test('a processed upload plays HLS in the Feed and serves its cover and both renditions', async ({ page, request }) => {
  const auth = await login(request)
  const viewer = await login(request, 'viewer')
  const title = `HLS integration ${randomUUID()}`
  const { videoId } = await register(request, auth, title)
  const { version } = await uploadSource(request, auth, videoId, readFileSync(fixture('transcode.mp4')))
  const stateUrl = `/api/v1/videos/${videoId}/processing`
  const assetsUrl = `/api/v1/feed/${videoId}/hls`
  expect((await request.get(stateUrl, { headers: viewer })).status()).toBe(404)
  expect((await request.get(`${assetsUrl}/master.m3u8`)).status()).toBe(404)
  await expect.poll(async () => (await getJob(request, auth, videoId)).status, {
    timeout: 30_000, intervals: [200, 400, 800],
  }).toBe('READY')
  expect(await getJob(request, auth, videoId)).toMatchObject({ progress: 100, errorCode: null })

  const publication = `/api/v1/videos/${videoId}/publication`
  await checked(await request.put(publication, { headers: auth }))
  try {
    const original = await playback(request, videoId)
    expect(new URL(original.playbackUrl).searchParams.get('versionId')).toBe(version)
    const grant = await checked<{ playbackUrl: string; posterUrl: string }>(await request.get(
      `/api/v1/feed/${videoId}/playback?format=hls`))
    expect(new URL(grant.playbackUrl).pathname).toBe(`${assetsUrl}/master.m3u8`)
    expect(new URL(grant.posterUrl).pathname).toBe(`${assetsUrl}/cover.jpg`)
    const master = await request.get(grant.playbackUrl)
    expect(master.headers()['content-type']).toContain('mpegurl')
    expect(await master.text()).toContain('low/index.m3u8')
    expect(await master.text()).toContain('high/index.m3u8')
    for (const level of ['low', 'high']) {
      const playlist = await request.get(`${assetsUrl}/${level}/index.m3u8`)
      expect(await playlist.text()).toContain('#EXT-X-ENDLIST')
      expect(await playlist.text()).toContain('segment-00002.ts')
      const segment = await request.get(`${assetsUrl}/${level}/segment-00000.ts`, { maxRedirects: 0 })
      expect(segment.status()).toBe(307)
      expect(new URL(segment.headers().location).origin).toBe(minioOrigin)
      const media = await request.get(segment.headers().location)
      expect(media.headers()['content-type']).toBe('video/mp2t')
      expect((await media.body())[0]).toBe(0x47)
    }
    const poster = await request.get(grant.posterUrl)
    expect(poster.headers()['content-type']).toBe('image/jpeg')
    expect((await poster.body()).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
    const segmentReceived = page.waitForResponse((response) => {
      const url = new URL(response.url())
      return url.origin === minioOrigin && url.pathname.endsWith('segment-00000.ts') && response.ok()
    })
    let allowPlayback!: () => void
    const hold = new Promise<void>((resolve) => { allowPlayback = resolve })
    await page.route((url) => url.pathname.startsWith(assetsUrl + '/') && url.pathname.endsWith('.ts'), async (route) => {
      await hold
      await route.continue()
    })
    const player = page.getByLabel(`播放 ${title}`, { exact: true })
    try {
      await page.goto(`/watch/${videoId}`)
      await expect(player).toHaveAttribute('poster', grant.posterUrl)
    } finally {
      allowPlayback()
    }
    await segmentReceived
    await page.waitForFunction((id) => performance.getEntriesByName('mediaflow:watch:first-frame')
      .some((entry) => (entry as PerformanceMeasure).detail === id), videoId)
    await expect(player).toBeVisible()
  } finally {
    await checked(await request.delete(publication, { headers: auth }))
  }
  for (const path of ['/master.m3u8', '/low/index.m3u8', '/high/segment-00000.ts', '/cover.jpg']) {
    expect((await request.get(assetsUrl + path)).status()).toBe(404)
  }
})

test('Studio shows a real FFmpeg failure and retries the same source as a new job', async ({ page, request }) => {
  const auth = await login(request)
  const title = `Invalid media ${randomUUID()}`
  const { videoId } = await register(request, auth, title)
  await uploadSource(request, auth, videoId, Buffer.from('Missing video track'))
  await expect.poll(async () => (await getJob(request, auth, videoId)).status, { timeout: 20_000 }).toBe('FAILED')
  const original = await getJob(request, auth, videoId)
  expect(original.errorCode).toBe('invalid_media')
  await page.goto('/studio/videos')
  await page.getByLabel('账号').fill('creator')
  await page.getByLabel('密码', { exact: true }).fill(password('creator'))
  await page.getByRole('button', { name: '登录', exact: true }).click()
  const row = page.getByRole('row').filter({ hasText: title })
  await expect(row).toContainText('无法读取 MP4 的视频轨')
  await expect(row.getByRole('button', { name: '发布', exact: true })).toHaveCount(0)
  await row.getByRole('button', { name: '重试处理' }).click()
  await expect.poll(async () => (await getJob(request, auth, videoId)).jobId).not.toBe(original.jobId)
  await expect(row).toContainText('无法读取 MP4 的视频轨', { timeout: 15_000 })
})

test('a stopped broker preserves upload confirmation and an interrupted Worker resumes the queued job @media-fault', async ({ request }) => {
  test.setTimeout(120_000)
  const auth = await login(request)
  const { videoId } = await register(request, auth, `Media recovery ${randomUUID()}`)
  const bytes = readFileSync(fixture('transcode.mp4'))
  const worker = 'mediaflow-release-test-worker-1'
  if (docker('inspect', '--format', '{{.State.Health.Status}}', broker) !== 'healthy') {
    throw new Error('The isolated Kafka broker must be healthy before this test.')
  }
  let jobId: string | undefined
  docker('stop', broker)
  try {
    await uploadSource(request, auth, videoId, bytes)
    const job = await getJob(request, auth, videoId)
    expect(job.status).toBe('QUEUED')
    jobId = job.jobId
  } finally {
    docker('start', broker)
  }
  await expect.poll(async () => (await getJob(request, auth, videoId)).status,
    { timeout: 30_000, intervals: [100, 200, 250] }).toBe('PROCESSING')
  docker('restart', '--timeout', '0', worker)
  expect((await getJob(request, auth, videoId)).status).toBe('PROCESSING')
  await expect.poll(async () => (await getJob(request, auth, videoId)).status, { timeout: 70_000 }).toBe('READY')
  expect(await getJob(request, auth, videoId)).toMatchObject({ jobId, progress: 100 })
})

test('a replayed task commits its Kafka offset without writing a second set of renditions @media-replay', async ({ request }) => {
  test.setTimeout(70_000)
  const auth = await login(request)
  const { videoId } = await register(request, auth, `Media replay ${randomUUID()}`)
  const { target, version } = await uploadSource(request, auth, videoId, readFileSync(fixture('transcode.mp4')))
  await expect.poll(async () => (await getJob(request, auth, videoId)).status, { timeout: 30_000 }).toBe('READY')
  const original = await getJob(request, auth, videoId)
  const prefix = `/data/mediaflow-source/renditions/${videoId}/${original.jobId}`
  const outputs = () => docker('exec', 'mediaflow-release-test-minio-1', 'find', prefix,
    '-mindepth', '1', '-maxdepth', '1', '-type', 'd')
  const before = outputs()
  expect(before.split(/\r?\n/)).toHaveLength(1)
  expect(before).toContain(original.jobId)
  const topic = 'media.transcode.requested.v1'
  function offsets() {
    return docker('exec', broker, '/opt/kafka/bin/kafka-consumer-groups.sh', '--bootstrap-server',
      'localhost:9092', '--group', 'mediaflow-worker-v1', '--describe', '--offsets')
      .split(/\r?\n/).map((line) => line.trim().split(/\s+/))
      .filter((fields) => fields[1] === topic)
  }
  const total = (rows: string[][]) => rows.reduce((sum, fields) => sum + Number(fields[4]), 0)
  const beforeReplay = total(offsets())
  const input = {
    eventId: original.jobId,
    eventType: 'media.transcode.requested',
    schemaVersion: 1,
    occurredAt: original.queuedAt,
    payload: { videoId, sourceVersion: version, sourceKey: new URL(target.uploadUrl).pathname.split('/').slice(2).join('/') },
  }
  execFileSync('docker', ['exec', '-i', broker, '/opt/kafka/bin/kafka-console-producer.sh', '--bootstrap-server',
    'localhost:9092', '--topic', topic, '--property', 'parse.key=true', '--property', 'key.separator=|'],
  { input: `${videoId}|${JSON.stringify(input)}\n`, windowsHide: true, timeout: 30_000 })
  await expect.poll(() => {
    const partitions = offsets()
    return partitions.length === 4 && total(partitions) === beforeReplay + 1
      && partitions.every((fields) => fields[4] === '0' || fields[5] === '0')
  }, { timeout: 25_000, intervals: [300, 1000] }).toBe(true)
  expect(outputs()).toBe(before)
  expect(await getJob(request, auth, videoId)).toEqual(original)
})
