import { request } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FeedVideo, MediaJobStatus } from '../src/api'
import { benchmarkHost, benchmarkImages, switchIsolatedApi } from './benchmark-environment'
import { checked, login, publishFixture } from './feed-fixtures'
import { detailMeter, meter } from './metrics'
import { baseURL, dataRoot, fixture } from './settings'

const started = new Date()
const stamp = started.toISOString().replace(/[-:.]/g, '')
const output = join(dataRoot, 'benchmarks', `detail-cache-${stamp}`)
const api = await request.newContext({ baseURL })
const auth = await login(api)
const modes = ['off', 'redis', 'layered'] as const
const concurrency = 8
const warmup = 256
const measured = 2048
const results = ['local-hit', 'redis-hit', 'redis-miss', 'redis-fallback', 'metadata-db'] as const
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const write = (name: string, data: unknown) => writeFileSync(join(output, name), JSON.stringify(data, null, 2))

const video = await publishFixture(api, auth, `详情缓存 ${stamp} #CacheBench`, fixture('preview.mp4'))
const detailURL = `${baseURL}/api/v1/feed/${video.videoId}`
const publication = `/api/v1/videos/${video.videoId}/publication`

async function load(count: number) {
  const started = performance.now()
  const blocks = await Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
    const samples = []
    for (let index = worker; index < count; index += concurrency) {
      const start = performance.now()
      let status = 0
      let ok = false
      try {
        const response = await fetch(detailURL, { signal: AbortSignal.timeout(10_000) })
        status = response.status
        const item = await response.json() as FeedVideo
        ok = response.ok && item.videoId === video.videoId && item.title === video.title && item.tags?.includes('cachebench') === true
      } catch {
        // Record a failed request with its original latency.
      }
      samples.push({ index, status, ok, ms: performance.now() - start })
    }
    return samples
  }))
  return { seconds: (performance.now() - started) / 1000, samples: blocks.flat() }
}

async function metadataMetrics() {
  return Object.fromEntries(await Promise.all(results.map(async result =>
    [result, (await meter(api, auth, detailMeter, `result:${result}`)).COUNT])))
}

try {
  const deadline = Date.now() + 30_000
  while (true) {
    const job = await checked<MediaJobStatus>(await api.get(`/api/v1/videos/${video.videoId}/processing`, { headers: auth }))
    if (job.status === 'READY') break
    if (job.status === 'FAILED' || Date.now() >= deadline) throw new Error('The fixture did not finish processing.')
    await sleep(250)
  }
  mkdirSync(output, { recursive: true })
  write('metadata.json', { startedAt: started.toISOString(), host: benchmarkHost(), videoId: video.videoId,
    origin: baseURL, modes, concurrency, warmup, measured, images: benchmarkImages(['api', 'web', 'mysql', 'redis']) })
  const summary = []
  for (const mode of modes) {
    switchIsolatedApi({ MEDIAFLOW_DETAIL_CACHE_MODE: mode })
    const prep = await load(warmup)
    if (prep.samples.some(sample => !sample.ok)) throw new Error(`Warmup failed for ${mode}.`)
    const before = await metadataMetrics()
    const { samples, seconds } = await load(measured)
    const after = await metadataMetrics()
    const counts = Object.fromEntries(results.map(result => [result, after[result] - before[result]]))
    const values = samples.filter(sample => sample.ok).map(sample => sample.ms).sort((a, b) => a - b)
    const quantile = (p: number) => values.length ? Number(values[Math.ceil(values.length * p) - 1].toFixed(2)) : null
    summary.push({ mode, requests: samples.length, successes: values.length, errors: samples.length - values.length,
      requestsPerSecond: Number((values.length / seconds).toFixed(1)), p50Ms: quantile(.5), p95Ms: quantile(.95),
      p99Ms: quantile(.99), counters: counts })
    write(`${mode}.json`, { samples, before, after })
  }
  write('summary.json', summary)
  console.log(output)
  console.log(JSON.stringify(summary, null, 2))
  if (summary.some(row => row.errors > 0) || summary[0].counters['metadata-db'] !== measured ||
      summary[1].counters['redis-hit'] < 1 || summary[2].counters['local-hit'] < 1) process.exitCode = 1
} finally {
  try {
    switchIsolatedApi({ MEDIAFLOW_DETAIL_CACHE_MODE: 'layered' })
    await checked(await api.delete(publication, { headers: auth }))
  } finally {
    await api.dispose()
  }
}
