import { request } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BookmarkPage, FeedPage, FeedVideo } from '../src/api'
import { checked, login, publishFixture } from './feed-fixtures'
import { baseURL, dataRoot, fixture } from './settings'

type Sample = { worker: number; trial: number; status: number | null; ms: number; ok: boolean }
type URLCase = { name: string; path: string; headers?: Record<string, string>; valid: (data: unknown) => boolean }
const started = new Date()
const runId = started.toISOString().replace(/[-:.]/g, '')
const output = join(dataRoot, 'benchmarks', `feed-access-${runId}`)
const api = await request.newContext({ baseURL })
const creator = await login(api)
const viewer = await login(api, 'viewer')
const videos: string[] = []
const concurrency = 8

async function run(scenario: URLCase, perWorker: number) {
  const begin = performance.now()
  const samples = (await Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
    const batch: Sample[] = []
    for (let trial = 1; trial <= perWorker; trial++) {
      const start = performance.now()
      let status: number | null = null
      let ok = false
      try {
        const response = await fetch(baseURL + scenario.path, {
          headers: scenario.headers, signal: AbortSignal.timeout(10_000),
        })
        status = response.status
        const body: unknown = await response.json()
        ok = status === 200 && scenario.valid(body)
      } catch {
        // Keep the attempt in the error-rate denominator.
      }
      batch.push({ worker, trial, status, ms: performance.now() - start, ok })
    }
    return batch
  }))).flat()
  return { samples, elapsedSeconds: (performance.now() - begin) / 1000 }
}

try {
  mkdirSync(output, { recursive: true })
  for (let index = 0; index < 25; index++) {
    const item = await publishFixture(api, creator, `浏览基线 ${runId} ${index + 1}`, fixture('preview.mp4'))
    videos.push(item.videoId)
    await checked(await api.put(`/api/v1/feed/${item.videoId}/bookmarks`, { headers: viewer }))
  }
  const target = videos[20]
  const scenarios: URLCase[] = [
    { name: 'latest', path: '/api/v1/feed?limit=20', valid: data => (data as FeedPage).items?.length === 20 },
    { name: 'detail', path: `/api/v1/feed/${target}`, valid: data => (data as FeedVideo).videoId === target },
    { name: 'anchored', path: `/api/v1/feed?limit=20&startAt=${target}`,
      valid: data => (data as FeedPage).items?.length === 20 && (data as FeedPage).items[0].videoId === target },
    { name: 'bookmarks', path: '/api/v1/me/bookmarks?limit=20', headers: viewer,
      valid: data => (data as BookmarkPage).items?.length === 20 && (data as BookmarkPage).items[0].video.videoId === videos.at(-1) },
  ]
  const images = Object.fromEntries(['api', 'web', 'mysql'].map(service => [service,
    execFileSync('docker', ['inspect', '--format', '{{.Image}}', `mediaflow-release-test-${service}-1`], {
      encoding: 'utf8', windowsHide: true,
    }).trim()]))
  writeFileSync(join(output, 'metadata.json'), JSON.stringify({ startedAt: started.toISOString(), baseURL, images,
    concurrency, warmupPerWorker: 8, requestsPerCase: 1024, pageSize: 20, seededBookmarks: videos.length }, null, 2))
  const summary = []
  for (const scenario of scenarios) {
    const warmup = await run(scenario, 8)
    if (warmup.samples.some(sample => !sample.ok)) throw new Error(`Warmup failed for ${scenario.name}`)
    const result = await run(scenario, 128)
    const good = result.samples.filter(sample => sample.ok).map(sample => sample.ms).sort((a, b) => a - b)
    const at = (p: number) => good.length ? Number(good[Math.ceil(good.length * p) - 1].toFixed(2)) : null
    summary.push({ name: scenario.name, concurrency, samples: result.samples.length, successes: good.length,
      reqPerSecond: Number((good.length / result.elapsedSeconds).toFixed(1)),
      p50Ms: at(.5), p95Ms: at(.95), p99Ms: at(.99) })
    writeFileSync(join(output, `${scenario.name}.json`), JSON.stringify(result.samples))
  }
  writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2))
  console.log(output)
  console.log(JSON.stringify(summary, null, 2))
  if (summary.some(row => row.samples !== row.successes)) process.exitCode = 1
} finally {
  try {
    for (const videoId of videos) {
      await checked(await api.delete(`/api/v1/videos/${videoId}/publication`, { headers: creator }))
    }
  } finally {
    await api.dispose()
  }
}

