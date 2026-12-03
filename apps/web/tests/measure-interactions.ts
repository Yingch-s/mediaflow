import { request } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FeedVideo, InteractionState, MediaJobStatus } from '../src/api'
import { benchmarkHost, benchmarkImages, switchIsolatedApi } from './benchmark-environment'
import { checked, login, publishFixture } from './feed-fixtures'
import { meter, pendingMeter } from './metrics'
import { baseURL, dataRoot, fixture } from './settings'

type Kind = 'likes' | 'bookmarks'
type Account = 'creator' | 'viewer'
type Actor = { account: Account; kind: Kind; videoId: string }
type Sample = { worker: number; trial: number; method: 'PUT' | 'DELETE'; ms: number; status: number | null; ok: boolean }

const started = new Date()
const id = started.toISOString().replace(/[-:.]/g, '')
const output = join(dataRoot, 'benchmarks', `interaction-projection-${id}`)
const api = await request.newContext({ baseURL })
const auth = { creator: await login(api), viewer: await login(api, 'viewer') }
const videos: string[] = []
const warmupPerWorker = 128
const measuredPerCase = 1024
const modes = ['sync', 'async'] as const
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const write = (name: string, data: unknown) => writeFileSync(join(output, name), JSON.stringify(data, null, 2))
mkdirSync(output, { recursive: true })

async function workload(actors: Actor[], trialsPerActor: number) {
  const start = performance.now()
  const samples = await Promise.all(actors.map(async ({ account, kind, videoId }, worker) => {
    const url = `${baseURL}/api/v1/feed/${videoId}/${kind}`
    const results: Sample[] = []
    for (let trial = 1; trial <= trialsPerActor; trial++) {
      const enable = trial % 2 === 1
      const method = enable ? 'PUT' : 'DELETE'
      const begin = performance.now()
      let status: number | null = null
      let ok = false
      try {
        const response = await fetch(url, { method, headers: auth[account], signal: AbortSignal.timeout(10_000) })
        status = response.status
        const state = await response.json() as InteractionState
        ok = status === 200 && (kind === 'likes' ? state.liked : state.bookmarked) === enable
      } catch {
        // Include failed attempts in the error rate.
      }
      results.push({ worker, trial, method, ms: performance.now() - begin, status, ok })
    }
    return results
  }))
  return { samples: samples.flat(), seconds: (performance.now() - start) / 1000 }
}

function summarize(name: string, concurrency: number, result: Awaited<ReturnType<typeof workload>>) {
  const successful = result.samples.filter(sample => sample.ok).map(sample => sample.ms).sort((a, b) => a - b)
  const percentile = (fraction: number) => successful.length
    ? Number(successful[Math.ceil(successful.length * fraction) - 1].toFixed(2)) : null
  return {
    name, concurrency, requests: result.samples.length, successes: successful.length,
    requestsPerSecond: Number((successful.length / result.seconds).toFixed(1)),
    errorRate: (result.samples.length - successful.length) / result.samples.length,
    p50Ms: percentile(.5), p95Ms: percentile(.95), p99Ms: percentile(.99),
  }
}

async function drain() {
  const start = performance.now()
  let last = (await meter(api, auth.creator, pendingMeter)).VALUE
  const pendingAfterRequests = last
  while (last > 0 && performance.now() - start < 25_000) {
    await sleep(75)
    last = (await meter(api, auth.creator, pendingMeter)).VALUE
  }
  if (last !== 0) throw new Error(`Outbox did not drain. ${last} rows remain.`)
  return { pendingAfterRequests, drainMs: Math.round(performance.now() - start) }
}

async function projectionMetrics() {
  const [folds, shards, delay] = await Promise.all([
    meter(api, auth.creator, 'mediaflow.interactions.projection.folds'),
    meter(api, auth.creator, 'mediaflow.interactions.projection.shards'),
    meter(api, auth.creator, 'mediaflow.interactions.projection.delay'),
  ])
  return { folds: folds.COUNT, shards: shards.COUNT, delayTotalSeconds: delay.TOTAL_TIME }
}

try {
  for (let index = 0; index < 8; index++) {
    const video = await publishFixture(api, auth.creator, `互动压测 ${id} ${index + 1}`, fixture('preview.mp4'))
    videos.push(video.videoId)
  }
  await Promise.all(videos.map(async videoId => {
    const deadline = Date.now() + 60_000
    while (true) {
      const job = await checked<MediaJobStatus>(await api.get(`/api/v1/videos/${videoId}/processing`, { headers: auth.creator }))
      if (job.status === 'READY') return
      if (job.status === 'FAILED' || Date.now() >= deadline) throw new Error(`Fixture ${videoId} did not finish processing.`)
      await sleep(300)
    }
  }))
  const workloads: Array<{ name: string; actors: Actor[] }> = [
    { name: 'serial', actors: [{ account: 'creator', kind: 'likes', videoId: videos[0] }] },
    { name: 'distributed', actors: videos.map((videoId, index) => ({
      account: index < 4 ? 'creator' : 'viewer', kind: index % 2 ? 'bookmarks' : 'likes', videoId,
    })) },
    { name: 'hot-video', actors: (['creator', 'viewer'] as const).flatMap(account =>
      (['likes', 'bookmarks'] as const).map(kind => ({ account, kind, videoId: videos[0] }))) },
  ]
  write('metadata.json', { startedAt: started.toISOString(), images: benchmarkImages(['api', 'web', 'minio', 'mysql', 'kafka']),
    videos, modes, measuredPerCase, warmupPerWorker, origin: baseURL, database: 'MySQL 8.4', docker: benchmarkHost() })
  const summary = []
  for (const mode of modes) {
    switchIsolatedApi({ MEDIAFLOW_INTERACTIONS_ASYNC: String(mode === 'async'), MEDIAFLOW_RATE_LIMIT_ENABLED: 'false' })
    for (const { name, actors } of workloads) {
      const warmup = await workload(actors, warmupPerWorker)
      if (warmup.samples.some(sample => !sample.ok)) throw new Error(`Warmup failed for ${mode}/${name}.`)
      if (mode === 'async') await drain()
      const before = mode === 'async' ? await projectionMetrics() : null
      const result = await workload(actors, measuredPerCase / actors.length)
      const settled = mode === 'async' ? await drain() : null
      const after = mode === 'async' ? await projectionMetrics() : null
      const projection = before && after ? {
        ...settled, folds: after.folds - before.folds, shards: after.shards - before.shards,
        meanDelayMs: after.folds > before.folds
          ? Number((1000 * (after.delayTotalSeconds - before.delayTotalSeconds) / (after.folds - before.folds)).toFixed(2)) : null,
      } : null
      summary.push({ mode, ...summarize(name, actors.length, result), projection })
      write(`${mode}-${name}.json`, { samples: result.samples, before, after })
    }
    for (const videoId of videos) {
      const root = `/api/v1/feed/${videoId}`
      const clip = await checked<FeedVideo>(await api.get(root))
      if (clip.likeCount !== 0 || clip.bookmarkCount !== 0) throw new Error(`Public totals did not settle for ${mode}.`)
      for (const account of ['creator', 'viewer'] as const) {
        const state = await checked<InteractionState>(await api.get(`${root}/interactions`, { headers: auth[account] }))
        if (state.liked || state.bookmarked || state.likeCount !== 0 || state.bookmarkCount !== 0) {
          throw new Error(`Membership and totals did not settle for ${mode}.`)
        }
      }
    }
  }
  write('summary.json', summary)
  console.log(output)
  console.log(JSON.stringify(summary, null, 2))
  if (summary.some(row => row.errorRate)) process.exitCode = 1
} finally {
  try {
    switchIsolatedApi({ MEDIAFLOW_INTERACTIONS_ASYNC: 'true', MEDIAFLOW_RATE_LIMIT_ENABLED: 'true' })
    for (const videoId of videos) {
      await checked(await api.delete(`/api/v1/videos/${videoId}/publication`, { headers: auth.creator }))
    }
  } finally {
    await api.dispose()
  }
}
