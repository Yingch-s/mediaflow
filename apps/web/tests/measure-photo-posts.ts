import { request } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { benchmarkHost, benchmarkImages } from './benchmark-environment'
import { checked } from './feed-fixtures'
import { album, newPhotoDraft, photoGrant, photoInputs, photos, publishedWork, type Gallery, type PhotoDraft } from './photo-fixtures'
import { baseURL, dataRoot, minioOrigin } from './settings'

const started = new Date()
const output = join(dataRoot, 'benchmarks', `photo-posts-load-${started.toISOString().replace(/[-:.]/g, '')}`)
const api = await request.newContext({ baseURL, timeout: 10000 })
const images = photoInputs()
const published = new Set<string>()
const summaries: object[] = []

function save(name: string, value: unknown) {
  writeFileSync(join(output, name + '.json'), JSON.stringify(value, null, 2))
}

async function measure(name: string, count: number, concurrency: number, warmup: number,
                       run: (index: number) => Promise<{ status: number; ok: boolean; confirmMs?: number }>) {
  async function sample(start: number, length: number) {
    const begin = performance.now()
    const lanes = await Promise.all(Array.from({ length: concurrency }, async (_, lane) => {
      const rows = []
      for (let index = start + lane; index < start + length; index += concurrency) {
        const before = performance.now()
        let result: Awaited<ReturnType<typeof run>> = { status: 0, ok: false }
        try {
          result = await run(index)
        } catch {
          // Keep transport and validation failures in the sample without logging signed URLs.
        }
        rows.push({ index, ...result, ms: performance.now() - before })
      }
      return rows
    }))
    return { rows: lanes.flat(), seconds: (performance.now() - begin) / 1000 }
  }
  const ready = await sample(0, warmup)
  if (ready.rows.some(row => !row.ok)) {
    save(name + '-warmup', ready.rows)
    throw new Error(`Warmup failed for ${name}.`)
  }
  const { rows, seconds } = await sample(warmup, count)
  save(name, rows)
  const success = rows.filter(row => row.ok)
  const latency = success.map(row => row.ms).sort((a, b) => a - b)
  const confirmation = success.flatMap(row => row.confirmMs === undefined ? [] : [row.confirmMs]).sort((a, b) => a - b)
  const percentile = (values: number[], p: number) => values.length ? Number(values[Math.ceil(values.length * p) - 1].toFixed(2)) : null
  summaries.push({ name, count, concurrency, warmup, successes: success.length,
    perSecond: Number((success.length / seconds).toFixed(1)), p95Ms: percentile(latency, .95), p99Ms: percentile(latency, .99),
    ...(confirmation.length ? { confirmP99Ms: percentile(confirmation, .99) } : {}) })
  if (success.length !== count) process.exitCode = 1
}

function pinned(value: string) {
  const url = new URL(value)
  return url.origin === minioOrigin && Boolean(url.searchParams.get('versionId'))
}

try {
  const username = `bench_photo_${randomUUID().slice(0, 8)}`
  const session = await checked<{ accessToken: string }>(await api.post('/api/v1/auth/register', {
    data: { username, displayName: username, password: `Photo benchmark ${randomUUID()}!` },
  }))
  const headers = { Authorization: 'Bearer ' + session.accessToken }
  async function publish(title: string) {
    const draft = await newPhotoDraft(api, headers, title, images)
    const id = draft.videoId
    await Promise.all(images.map(async (image, index) => {
      const grant = await photoGrant(api, headers, id, index + 1)
      const upload = await api.put(grant.uploadUrl, { headers: grant.headers, data: image.bytes })
      if (!upload.ok()) throw new Error(`Photo PUT returned HTTP ${upload.status()}.`)
    }))
    const before = performance.now()
    const complete = await checked<PhotoDraft>(await api.post(`${photos}/${id}/complete`, { headers }))
    const confirmMs = performance.now() - before
    const response = await api.put(publishedWork(id), { headers })
    if (response.ok()) published.add(id)
    return { id, status: response.status(), ok: response.ok() && complete.status === 'UPLOADED', confirmMs }
  }
  try {
    mkdirSync(output, { recursive: true })
    save('metadata', { startedAt: started.toISOString(), baseURL, host: benchmarkHost(),
      images: benchmarkImages(['api', 'web', 'mysql', 'redis', 'minio']), fixtures: images.map(({ mediaType, sizeBytes }) => ({ mediaType, sizeBytes })) })
    const seed = await publish('Photo measurement seed')
    if (!seed.ok) throw new Error('Could not publish the sample.')
    const path = baseURL + album(seed.id)
    await measure('gallery', 512, 8, 64, async () => {
      const response = await fetch(path, { signal: AbortSignal.timeout(6000) })
      const value: Gallery = await response.json()
      return { status: response.status, ok: response.ok && value.images.length === images.length
        && value.images.every((item, index) => item.position === index + 1 && pinned(item.url)) }
    })
    await measure('cover', 256, 8, 32, async () => {
      const response = await fetch(path + '/1', { redirect: 'manual', signal: AbortSignal.timeout(6000) })
      const location = response.headers.get('location')
      return { status: response.status, ok: response.status === 307 && Boolean(location && pinned(location)) }
    })
    await measure('publish', 32, 4, 8, index => publish('Photo measurement ' + index))
    save('summary', summaries)
    console.log(output)
    console.log(JSON.stringify(summaries, null, 2))
  } finally {
    for (const id of published) await checked(await api.delete(publishedWork(id), { headers }))
  }
} finally {
  await api.dispose()
}
