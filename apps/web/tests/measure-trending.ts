import { request } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FeedVideo, MediaJobStatus } from '../src/api'
import { benchmarkHost, benchmarkImages, switchIsolatedApi } from './benchmark-environment'
import { checked, login, publishFixture } from './feed-fixtures'
import { meter } from './metrics'
import { baseURL, dataRoot, fixture } from './settings'

const stamp = new Date().toISOString().replace(/[-:.]/g, '')
const output = join(dataRoot, 'benchmarks', `trending-cache-${stamp}`)
const api = await request.newContext({ baseURL })
const auth = await login(api)
const videos: string[] = []
const concurrency = 8
const repetitions = 3
const warmup = 128
const measured = 1024
const scenarios = [12, 50]
const cacheResults = ['rank-db', 'redis-hit', 'local-hit', 'visibility-refresh']
const rankURL = '/api/v1/discovery/trending'
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const write = (name: string, data: unknown) => writeFileSync(join(output, name), JSON.stringify(data, null, 2))

async function counters() {
  return Object.fromEntries(await Promise.all(cacheResults.map(async result =>
    [result, (await meter(api, auth, 'mediaflow.trending.cache.requests', `result:${result}`)).COUNT])))
}

async function workload(limit: number, count: number, order: string) {
  const start = performance.now()
  const url = `${baseURL}${rankURL}?limit=${limit}`
  const workers = await Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
    const samples = []
    for (let sample = worker; sample < count; sample += concurrency) {
      const begin = performance.now()
      let status = 0
      let ok = false
      try {
        const result = await fetch(url, { signal: AbortSignal.timeout(10_000) })
        status = result.status
        const rows = await result.json() as FeedVideo[]
        ok = result.ok && rows.length === limit && rows.map(row => row.videoId).join(',') === order
      } catch {
        // Keep transport and parsing failures in the measured results.
      }
      samples.push({ sample, status, ok, ms: performance.now() - begin })
    }
    return samples
  }))
  return { samples: workers.flat(), seconds: (performance.now() - start) / 1000 }
}

try {
  const existing = await checked<FeedVideo[]>(await api.get(rankURL, { params: { limit: 50 } }))
  const fixtureCount = Math.max(16, 64 - existing.length)
  for (let index = 0; index < fixtureCount; index++) {
    const video = await publishFixture(api, auth, `热榜压测 ${stamp} ${index + 1}`, fixture('preview.mp4'))
    videos.push(video.videoId)
  }
  await Promise.all(videos.map(async videoId => {
    const end = Date.now() + 150_000
    while (true) {
      const job = await checked<MediaJobStatus>(await api.get(`/api/v1/videos/${videoId}/processing`, { headers: auth }))
      if (job.status === 'READY') return
      if (job.status === 'FAILED' || Date.now() >= end) throw new Error(`Fixture ${videoId} did not finish processing.`)
      await sleep(300)
    }
  }))
  mkdirSync(output, { recursive: true })
  const summary = []
  write('metadata.json', { stamp, fixtureCount, origin: baseURL, docker: benchmarkHost(), concurrency,
    repetitions, warmup, measured, scenarios, images: benchmarkImages(['api', 'web', 'mysql', 'redis', 'prometheus']) })
  for (let round = 1; round <= repetitions; round++) {
    let baselineOrder = ''
    for (const enabled of round % 2 === 0 ? [true, false] : [false, true]) {
      switchIsolatedApi({ MEDIAFLOW_TRENDING_CACHE_ENABLED: String(enabled) })
      const expected = await checked<FeedVideo[]>(await api.get(rankURL, { params: { limit: 50 } }))
      if (expected.length !== 50) throw new Error('Trending needs 50 published, recent samples for this comparison.')
      const fullOrder = expected.map(row => row.videoId).join(',')
      if (baselineOrder && baselineOrder !== fullOrder) throw new Error('Ranking changed between modes during the comparison.')
      baselineOrder = fullOrder
      for (const limit of scenarios) {
        const order = expected.slice(0, limit).map(row => row.videoId).join(',')
        const dryRun = await workload(limit, warmup, order)
        if (dryRun.samples.some(sample => !sample.ok)) throw new Error('Trending warmup failed.')
        const before = await counters()
        const { samples, seconds } = await workload(limit, measured, order)
        const after = await counters()
        const deltas = Object.fromEntries(cacheResults.map(result => [result, after[result] - before[result]]))
        const successful = samples.filter(sample => sample.ok).map(sample => sample.ms).sort((first, second) => first - second)
        const percentile = (fraction: number) => successful.length
          ? Number(successful[Math.ceil(fraction * successful.length) - 1].toFixed(2)) : null
        summary.push({ round, enabled, limit, measured, successes: successful.length,
          requestsPerSecond: Number((successful.length / seconds).toFixed(1)), p95Ms: percentile(.95), p99Ms: percentile(.99), counters: deltas })
        write(`round-${round}-${enabled ? 'on' : 'off'}-${limit}.json`, { samples, before, after })
      }
    }
  }
  write('summary.json', summary)
  console.log(output)
  console.log(JSON.stringify(summary, null, 2))
  if (summary.some(row => row.successes !== measured || (row.enabled ? row.counters['rank-db'] >= measured : row.counters['rank-db'] !== measured))) {
    process.exitCode = 1
  }
} finally {
  try {
    switchIsolatedApi({ MEDIAFLOW_TRENDING_CACHE_ENABLED: 'true' })
    for (const videoId of videos) {
      await checked(await api.delete(`/api/v1/videos/${videoId}/publication`, { headers: auth }))
    }
  } finally {
    await api.dispose()
  }
}
