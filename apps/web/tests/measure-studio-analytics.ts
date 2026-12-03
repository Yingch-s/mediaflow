import { request } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { benchmarkHost, benchmarkImages } from './benchmark-environment'
import { checked, publishFixture } from './feed-fixtures'
import { baseURL, dataRoot, fixture } from './settings'

const started = new Date()
const output = join(dataRoot, 'benchmarks', `studio-analytics-load-${started.toISOString().replace(/[-:.]/g, '')}`)
const api = await request.newContext({ baseURL })
const prefix = '/api/v1'
const channel = prefix + '/studio/analytics'
const summaries: { name: string; count: number; concurrency: number; warmup: number; successes: number;
  requestsPerSecond: number; p95Ms: number | null; p99Ms: number | null }[] = []
type Report = { totals: { plays: number; watchedMs: number; completed: number }; points: unknown[]; topWorks: unknown[];
  work: { id: string } | null }

async function measure(name: string, count: number, concurrency: number, warmup: number,
                       call: (index: number) => Promise<Response>, valid: (response: Response) => Promise<boolean>) {
  async function take(start: number, length: number) {
    const begin = performance.now()
    const results = await Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
      const rows = []
      for (let index = start + worker; index < start + length; index += concurrency) {
        const sentAt = performance.now()
        let status = 0
        let ok = false
        try {
          const response = await call(index)
          status = response.status
          ok = await valid(response)
        } catch {
          // Keep failed requests in the measured sample.
        }
        rows.push({ index, status, ok, ms: performance.now() - sentAt })
      }
      return rows
    }))
    return { samples: results.flat(), seconds: (performance.now() - begin) / 1000 }
  }
  const ready = await take(0, warmup)
  if (ready.samples.some(row => !row.ok)) {
    writeFileSync(join(output, name + '-warmup.json'), JSON.stringify(ready.samples))
    throw new Error(`Warmup failed for ${name}.`)
  }
  const { samples, seconds } = await take(warmup, count)
  writeFileSync(join(output, name + '.json'), JSON.stringify(samples))
  const success = samples.filter(row => row.ok).map(row => row.ms).sort((a, b) => a - b)
  const percentile = (p: number) => success.length ? Number(success[Math.ceil(p * success.length) - 1].toFixed(2)) : null
  summaries.push({ name, count, concurrency, warmup, successes: success.length,
    requestsPerSecond: Number((success.length / seconds).toFixed(1)), p95Ms: percentile(.95), p99Ms: percentile(.99) })
}

try {
  const username = `bench_play_${randomUUID().slice(0, 10)}`
  const session = await checked<{ accessToken: string }>(await api.post(prefix + '/auth/register', {
    data: { username, displayName: username, password: `Analytics benchmark ${randomUUID()}!` },
  }))
  const headers = { Authorization: 'Bearer ' + session.accessToken }
  const clips: Awaited<ReturnType<typeof publishFixture>>[] = []
  const playbackPath = (id: string) => `${prefix}/feed/${id}/telemetry/playback`
  const play = (id: string, playbackId: string, watchedMs: number, ended = false, source = 'direct') =>
    fetch(baseURL + playbackPath(id), {
      signal: AbortSignal.timeout(6000), method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playbackId, watchedMs, durationMs: 10000, ended, source }),
    })
  try {
    for (const number of [1, 2, 3, 4]) {
      const clip = await publishFixture(api, headers, 'Analytics measurement ' + number, fixture('preview.mp4'))
      clips.push(clip)
      for (let index = 0; index < 16; index++) {
        if ((await play(clip.videoId, randomUUID(), 2000, false, index % 2 ? 'search' : 'foryou')).status !== 204) {
          throw new Error('Could not seed the analytics report.')
        }
      }
    }
    const hot = clips[0].videoId
    const video = channel + '/videos/' + hot
    const read = (path: string) => () => fetch(baseURL + path, { signal: AbortSignal.timeout(6000), headers })
    const fresh = async (response: Response) => response.status === 204
    mkdirSync(output, { recursive: true })
    writeFileSync(join(output, 'metadata.json'), JSON.stringify({ startedAt: started.toISOString(), baseURL,
      host: benchmarkHost(), images: benchmarkImages(['api', 'web', 'mysql', 'redis']), works: 4, seededPlays: 64 }, null, 2))

    await measure('channel-report', 512, 8, 64, read(channel), async response => {
      const value: Report = await response.json()
      return response.ok && value.totals.plays === 64 && value.topWorks.length === 4 && value.points.length === 7
    })
    await measure('work-report', 512, 8, 64, read(video), async response => {
      const value: Report = await response.json()
      return response.ok && value.work?.id === hot && value.totals.plays === 16 && value.points.length === 7
    })
    const ids = Array.from({ length: 144 }, () => randomUUID())
    await measure('playback-start', 128, 8, 16, index => play(hot, ids[index], 2500), fresh)
    await measure('playback-update', 128, 8, 16, index => play(hot, ids[index], 9300, true), fresh)
    const final = await checked<Report>(await api.get(video, { headers }))
    if (final.totals.plays !== 160 || final.totals.watchedMs !== 16 * 2000 + 144 * 9300 || final.totals.completed !== 144) {
      throw new Error('The playback counters do not match accepted sessions.')
    }
    writeFileSync(join(output, 'summary.json'), JSON.stringify(summaries, null, 2))
    console.log(output)
    console.log(JSON.stringify(summaries, null, 2))
    if (summaries.some(row => row.successes !== row.count)) process.exitCode = 1
  } finally {
    for (const clip of clips) await checked(await api.delete(`${prefix}/videos/${clip.videoId}/publication`, { headers }))
  }
} finally {
  await api.dispose()
}
