import { request } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FeedVideo } from '../src/api'
import { benchmarkHost, benchmarkImages } from './benchmark-environment'
import { checked, publishFixture, register } from './feed-fixtures'
import { baseURL, dataRoot, fixture } from './settings'

const started = new Date()
const output = join(dataRoot, 'benchmarks', `studio-editor-load-${started.toISOString().replace(/[-:.]/g, '')}`)
const api = await request.newContext({ baseURL })
const prefix = '/api/v1'
const summaries: { name: string; count: number; concurrency: number; warmup: number; successes: number;
  requestsPerSecond: number; p95Ms: number | null; p99Ms: number | null }[] = []
type Overview = { totals: { works: number; published: number }; recent: unknown[] }
type Editor = { videoId: string; revision: number; title: string }

async function measure<T>(name: string, path: string, count: number, concurrency: number, warmup: number,
                          headers: Record<string, string>, correct: (value: T, index: number) => boolean,
                          draft?: (index: number) => object) {
  async function sample(start: number, length: number) {
    const begin = performance.now()
    const workers = await Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
      const rows = []
      for (let index = start + worker; index < start + length; index += concurrency) {
        const at = performance.now()
        const body = draft?.(index)
        let status = 0
        let ok = false
        try {
          const response = await fetch(baseURL + path, {
            headers, signal: AbortSignal.timeout(6000), method: body ? 'PUT' : 'GET',
            body: body ? JSON.stringify(body) : undefined,
          })
          status = response.status
          ok = status === 200 && correct(await response.json(), index)
        } catch {
          // Keep failed requests in the measured sample.
        }
        rows.push({ index, status, ok, ms: performance.now() - at })
      }
      return rows
    }))
    return { samples: workers.flat(), seconds: (performance.now() - begin) / 1000 }
  }

  if ((await sample(0, warmup)).samples.some(row => !row.ok)) throw new Error(`Warmup failed for ${name}`)
  const { samples, seconds } = await sample(warmup, count)
  const successful = samples.filter(row => row.ok).map(row => row.ms).sort((a, b) => a - b)
  const percentile = (p: number) => successful.length ? Number(successful[Math.ceil(p * successful.length) - 1].toFixed(2)) : null
  summaries.push({ name, count, concurrency, warmup, successes: successful.length,
    requestsPerSecond: Number((successful.length / seconds).toFixed(1)), p95Ms: percentile(.95), p99Ms: percentile(.99) })
  writeFileSync(join(output, `${name}.json`), JSON.stringify(samples))
}

try {
  const username = `bench_studio_${randomUUID().slice(0, 10)}`
  const session = await checked<{ accessToken: string }>(await api.post(`${prefix}/auth/register`, {
    data: { username, displayName: username, password: `Studio benchmark ${randomUUID()}!` },
  }))
  const headers = { Authorization: 'Bearer ' + session.accessToken }
  const clip = await publishFixture(api, headers, 'Studio benchmark reel', fixture('preview.mp4'))
  const path = `${prefix}/videos/${clip.videoId}`
  const title = (index: number) => `Studio benchmark edit ${index}`
  try {
    for (let index = 0; index < 24; index++) {
      await register(api, headers, `Studio benchmark draft ${index}`)
    }
    mkdirSync(output, { recursive: true })
    writeFileSync(join(output, 'metadata.json'), JSON.stringify({ startedAt: started.toISOString(), baseURL,
      host: benchmarkHost(), images: benchmarkImages(['api', 'web', 'mysql', 'redis']), works: 25 }, null, 2))
    await measure<Overview>('overview', `${prefix}/videos/overview`, 512, 8, 64, headers,
      value => value.totals.works === 25 && value.totals.published === 1 && value.recent.length === 6)
    await measure<Editor>('editor-read', path + '/metadata', 512, 8, 64, headers,
      value => value.videoId === clip.videoId && value.revision === 0)
    await measure<FeedVideo>('public-detail', `${prefix}/feed/${clip.videoId}`, 512, 8, 64, {},
      value => value.videoId === clip.videoId && value.title === clip.title)
    await measure<Editor>('editor-save', path + '/metadata', 128, 1, 16, { ...headers, 'Content-Type': 'application/json' },
      (value, index) => value.title === title(index) && value.revision === index + 1,
      index => ({ revision: index, title: title(index), description: 'Studio benchmark', tags: ['measured'] }))
    writeFileSync(join(output, 'summary.json'), JSON.stringify(summaries, null, 2))
    console.log(output)
    console.log(JSON.stringify(summaries, null, 2))
    if (summaries.some(summary => summary.successes !== summary.count)) process.exitCode = 1
  } finally {
    await checked(await api.delete(path + '/publication', { headers }))
  }
} finally {
  await api.dispose()
}
