import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { expect, test, type Page, type Request } from '@playwright/test'
import { checked, login, playback, register } from './feed-fixtures'
import { interruptAfterParts, isPartPut, partNumber, payloadSizes } from './multipart-browser'
import { fixture, password } from './settings'

const MiB = 1024 * 1024
const partDigest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('base64')

async function openStudio(page: Page, title: string, file: string) {
  await page.goto('/studio/upload')
  await page.getByLabel('账号').fill('creator')
  await page.getByLabel('密码', { exact: true }).fill(password('creator'))
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByLabel('作品标题').fill(title)
  await page.getByLabel('选择 MP4 文件').setInputFiles(file)
}

test('Studio reload reuses persisted parts and publishes byte-identical media', async ({ page, request }) => {
  const title = `Multipart resume ${randomUUID()}`
  const source = fixture('studio-49MiB.mp4')
  await openStudio(page, title, source)
  const endInterruption = await interruptAfterParts(page, 3)
  try {
    await page.getByRole('button', { name: '开始上传' }).click()
    await expect(page.getByRole('alert')).toContainText('文件传输中断')
  } finally {
    expect((await endInterruption()).map(partNumber).sort()).toEqual([1, 2, 3])
  }
  const videoId = new URL(page.url()).searchParams.get('video')
  expect(videoId).toBeTruthy()

  await page.reload()
  await expect(page.getByRole('heading', { name: '继续上传' })).toBeVisible()
  await expect(page.getByLabel('作品标题')).toHaveValue(title)
  await page.getByLabel('选择 MP4 文件').setInputFiles(fixture('studio-48MiB.mp4'))
  await page.getByRole('button', { name: '开始上传' }).click()
  await expect(page.getByRole('alert')).toContainText('与上次上传的文件不同')
  await expect(page.getByRole('button', { name: '清除已上传分片' })).toBeEnabled()
  await page.getByLabel('选择 MP4 文件').setInputFiles(source)
  const resumed: Request[] = []
  page.on('request', (sent) => {
    if (isPartPut(sent)) resumed.push(sent)
  })
  const progress = page.waitForResponse((result) => result.request().method() === 'PUT'
    && result.url().endsWith('/multipart-upload') && result.ok())
  await page.getByRole('button', { name: '开始上传' }).click()
  const resumedSession = await (await progress).json()
  expect(resumedSession.receivedParts).toEqual([1, 2, 3])
  await expect(page.getByRole('status')).toHaveText('已确认上传')
  expect(resumed.map(partNumber).sort()).toEqual([4, 5, 6, 7])
  const requestSizes = await payloadSizes(resumed)
  expect(requestSizes.reduce((sum, bytes) => sum + bytes, 0)).toBe(25 * MiB)
  for (const sent of resumed) expect(sent.headers().authorization).toBeUndefined()

  const owner = await login(request)
  const job = await request.get(`/api/v1/videos/${videoId}/processing`, { headers: owner })
  expect(job.ok()).toBeTruthy()
  await checked(await request.put(`/api/v1/videos/${videoId}/publication`, { headers: owner }))
  try {
    const { playbackUrl } = await playback(request, videoId!)
    const remote = await fetch(playbackUrl)
    expect(remote.status).toBe(200)
    const storedHash = createHash('sha256')
    const reader = remote.body!.getReader()
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) storedHash.update(chunk.value)
    const localHash = createHash('sha256')
    for await (const chunk of createReadStream(source)) localHash.update(chunk)
    expect(storedHash.digest('base64')).toBe(localHash.digest('base64'))
  } finally {
    await checked(await request.delete(`/api/v1/videos/${videoId}/publication`, { headers: owner }))
  }
})

test('multipart rejects changed data, isolates owners, and confirms only once', async ({ request }) => {
  const owner = await login(request)
  const other = await login(request, 'viewer')
  const { videoId } = await register(request, owner, `Multipart safeguards ${randomUUID()}`)
  const source = readFileSync(fixture('preview.mp4'))
  const corrupt = Buffer.from(source)
  corrupt[corrupt.length - 1] ^= 1
  const manifest = { sizeBytes: source.length, partChecksums: [partDigest(source)] }
  const path = `/api/v1/videos/${videoId}/multipart-upload`
  const open = (headers = owner, data = manifest) => request.put(path, { headers, data })

  expect((await open(other)).status()).toBe(404)
  expect((await open(owner, { sizeBytes: 512 * MiB + 1, partChecksums: [] })).status()).toBe(400)
  const results = await Promise.all([open(), open()])
  const sessions = await Promise.all(results.map(checked<{ uploadId: string; receivedParts: number[] }>))
  expect(sessions[0]).toEqual(sessions[1])
  const session = `${path}/${sessions[0].uploadId}`
  const finish = () => request.post(`${session}/complete`, { headers: owner })
  expect(await (await finish()).json()).toHaveProperty('code', 'multipart_incomplete')
  expect((await request.post(`${session}/parts/1`, { headers: other })).status()).toBe(404)
  expect((await request.post(`${session}/complete`, { headers: other })).status()).toBe(404)
  expect((await request.get(path, { headers: other })).status()).toBe(404)
  expect((await request.delete(session, { headers: other })).status()).toBe(404)
  const wrongFile = await open(owner, { ...manifest, partChecksums: [partDigest(corrupt)] })
  expect(wrongFile.status()).toBe(409)
  expect(await wrongFile.json()).toHaveProperty('code', 'multipart_file_mismatch')

  const sign = async (target: string) => checked<{ uploadUrl: string; requiredHeaders: Record<string, string[]> }>(
    await request.post(`${target}/parts/1`, { headers: owner }))
  const part = await sign(session)
  const put = (link: typeof part, data: Buffer) => request.put(link.uploadUrl, {
    headers: Object.fromEntries(Object.entries(link.requiredHeaders).map(([name, values]) => [name, values.join(', ')])),
    data,
  })
  expect((await put(part, corrupt)).status()).toBe(400)
  expect(await (await open()).json()).toHaveProperty('receivedParts', [])
  expect((await put(part, source)).ok()).toBeTruthy()
  expect(await (await open()).json()).toHaveProperty('receivedParts', [1])

  expect((await request.delete(session, { headers: owner })).status()).toBe(204)
  expect((await put(part, source)).status()).toBe(404)
  const replacement = await checked<{ uploadId: string }>(await open())
  expect(replacement.uploadId).not.toBe(sessions[0].uploadId)
  const fresh = `${path}/${replacement.uploadId}`
  expect((await put(await sign(fresh), source)).ok()).toBeTruthy()
  expect((await request.delete(session, { headers: owner })).status()).toBe(204)
  expect(await (await request.get(path, { headers: owner })).json()).toHaveProperty('receivedParts', [1])
  const confirmed = await Promise.all(Array.from({ length: 2 }, async () => checked<{ sourceVersion: string }>(
    await request.post(`${fresh}/complete`, { headers: owner }))))
  expect(confirmed[0].sourceVersion).toBeTruthy()
  expect(confirmed[0]).toEqual(confirmed[1])
  expect(await (await open()).json()).toHaveProperty('completed', true)
})

test('Studio confirms a 512 MiB upload and recovers a lost confirmation response @multipart-max', async ({ page }) => {
  test.setTimeout(120_000)
  await openStudio(page, `Maximum multipart ${randomUUID()}`, fixture('studio-512MiB.mp4'))
  const uploaded: number[] = []
  page.on('response', (response) => {
    if (response.ok() && isPartPut(response.request())) uploaded.push(partNumber(response.request()))
  })
  await page.route('**/api/v1/videos/*/multipart-upload/*/complete', async (route) => {
    const completion = await route.fetch()
    expect(completion.status()).toBe(200)
    await route.abort('connectionreset')
  }, { times: 1 })
  await page.getByRole('button', { name: '开始上传' }).click()
  await expect(page.getByRole('alert')).toContainText('请求未完成', { timeout: 90_000 })
  expect(uploaded.sort((left, right) => left - right)).toEqual(Array.from({ length: 64 }, (_, index) => index + 1))
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.getByRole('status')).toHaveText('已确认上传', { timeout: 20_000 })
  expect(uploaded).toHaveLength(64)
})

test('expired multipart sessions are reclaimed without deleting the draft @multipart-ttl', async ({ request }) => {
  const owner = await login(request)
  const { videoId } = await register(request, owner, `Multipart expiry ${randomUUID()}`)
  const source = readFileSync(fixture('preview.mp4'))
  const manifest = { sizeBytes: source.length, partChecksums: [partDigest(source)] }
  const path = `/api/v1/videos/${videoId}/multipart-upload`
  const open = () => request.put(path, { headers: owner, data: manifest })
  const session = await checked<{ uploadId: string; expiresAt: string }>(await open())
  expect(Date.parse(session.expiresAt) - Date.now()).toBeLessThanOrEqual(12_000)
  const target = `${path}/${session.uploadId}`
  const link = await checked<{ uploadUrl: string; requiredHeaders: Record<string, string[]> }>(
    await request.post(`${target}/parts/1`, { headers: owner }))
  const put = await request.put(link.uploadUrl, {
    headers: Object.fromEntries(Object.entries(link.requiredHeaders).map(([name, values]) => [name, values.join(', ')])),
    data: source,
  })
  expect(put.ok()).toBeTruthy()
  expect(await (await open()).json()).toHaveProperty('receivedParts', [1])
  await expect.poll(async () => (await request.post(`${target}/parts/1`, { headers: owner })).status(), {
    timeout: 20_000, intervals: [200, 500, 1000],
  }).toBe(404)
  const replacement = await checked<{ uploadId: string; receivedParts: number[] }>(await open())
  expect(replacement.uploadId).not.toBe(session.uploadId)
  expect(replacement.receivedParts).toEqual([])
  const draft = await checked<{ status: string }>(await request.get(`/api/v1/videos/${videoId}`, { headers: owner }))
  expect(draft.status).toBe('PENDING_UPLOAD')
})
