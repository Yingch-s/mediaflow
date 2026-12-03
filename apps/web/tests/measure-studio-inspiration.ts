import { expect, request } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { benchmarkHost, benchmarkImages } from './benchmark-environment'
import { checked } from './feed-fixtures'
import { moderationAccount, publishedPhoto } from './moderation-fixtures'
import { publishedWork } from './photo-fixtures'
import { baseURL, dataRoot } from './settings'

const started = new Date()
const output = join(dataRoot, 'benchmarks', 'studio-inspiration-load-' + started.toISOString().replace(/[-:.]/g, ''))
const api = await request.newContext({ baseURL, timeout: 10_000 })
const path = '/api/v1'
const save = (name: string, data: unknown) => writeFileSync(join(output, name + '.json'), JSON.stringify(data, null, 2))
type Video = { videoId: string }
type Topic = { tag: string; videoCount: number }
type Overview = { works: { video: Video; saved: boolean }[]; topics: Topic[] }

async function measure(name: string, callsPerResult: number, load: () => Promise<Overview>, correct: (value: Overview) => boolean) {
  async function sample(count: number) {
    const start = performance.now()
    const lanes = await Promise.all(Array.from({ length: 8 }, async (_, lane) => {
      const rows = []
      for (let index = lane; index < count; index += 8) {
        const before = performance.now()
        let ok = false
        try { ok = correct(await load()) } catch { /* Count a failed view without storing response data. */ }
        rows.push({ index, ok, ms: performance.now() - before })
      }
      return rows
    }))
    return { rows: lanes.flat(), seconds: (performance.now() - start) / 1000 }
  }
  const warmup = await sample(32)
  save(name + '-warmup', warmup.rows)
  if (warmup.rows.some(row => !row.ok)) throw new Error('Warmup failed for ' + name)
  const { rows, seconds } = await sample(512)
  save(name, rows)
  const ms = rows.filter(row => row.ok).map(row => row.ms).sort((left, right) => left - right)
  const percentile = (p: number) => ms.length ? Number(ms[Math.ceil(ms.length * p) - 1].toFixed(2)) : null
  return { name, callsPerResult, requests: rows.length * callsPerResult, results: rows.length, successes: ms.length, concurrency: 8,
    resultsPerSecond: Number((ms.length / seconds).toFixed(2)), p95Ms: percentile(.95), p99Ms: percentile(.99) }
}

mkdirSync(output, { recursive: true })
try {
  const [viewer, author] = await Promise.all([moderationAccount(api), moderationAccount(api)])
  const videoId = await publishedPhoto(api, author.headers, 'Studio inspiration benchmark')
  try {
    for (const headers of [viewer.headers, author.headers]) {
      await checked(await api.put(path + '/feed/' + videoId + '/likes', { headers }))
    }
    await checked(await api.put(path + '/feed/' + videoId + '/bookmarks', { headers: viewer.headers }))
    await checked(await api.put(path + '/feed/' + videoId + '/bookmarks', { headers: author.headers }))
    async function get<T>(route: string, headers?: Record<string, string>): Promise<T> {
      const response = await fetch(baseURL + path + route, { headers, signal: AbortSignal.timeout(10_000) })
      if (!response.ok) throw new Error('An inspiration data request failed.')
      return response.json() as Promise<T>
    }
    const combined = () => get<Overview>('/studio/inspiration', viewer.headers)
    const separate = async () => {
      const [works, topics, bookmarks] = await Promise.all([
        get<Video[]>('/discovery/trending?limit=24'),
        get<Topic[]>('/discovery/topics?limit=20'),
        get<{ items: { video: Video }[]; nextCursor: string | null }>('/me/bookmarks?limit=50', viewer.headers),
      ])
      if (bookmarks.nextCursor) throw new Error('The baseline fixture unexpectedly tripped pagination.')
      const saved = new Set(bookmarks.items.map(row => row.video.videoId))
      return { works: works.map(video => ({ video, saved: saved.has(video.videoId) })), topics }
    }
    const key = ({ works, topics }: Overview) => JSON.stringify({
      works: works.map(row => [row.video.videoId, row.saved]),
      topics: topics.map(topic => [topic.tag, topic.videoCount]),
    })
    await expect.poll(async () => (await combined()).works.some(row => row.video.videoId === videoId && row.saved),
      { timeout: 15_000 }).toBe(true)
    const initial = await combined()
    if (!initial.works.some(row => row.video.videoId === videoId && row.saved) || !initial.topics.length) {
      throw new Error('The ranking fixture is missing.')
    }
    const expected = key(initial)
    const correct = (value: Overview) => key(value) === expected
    if (!correct(await separate())) throw new Error('The two workloads do not return the same ranking and saved state.')
    save('metadata', { startedAt: started.toISOString(), baseURL, host: benchmarkHost(),
      images: benchmarkImages(['api', 'web', 'mysql', 'redis']), works: initial.works.length, topics: initial.topics.length })
    const summary = [await measure('three-parallel-requests', 3, separate, correct), await measure('combined', 1, combined, correct)]
    save('summary', summary)
    console.log(output)
    console.log(JSON.stringify(summary, null, 2))
    if (summary.some(row => row.results !== row.successes)) process.exitCode = 1
  } finally {
    await checked(await api.delete(publishedWork(videoId), { headers: author.headers }))
  }
} finally {
  await api.dispose()
}
