import { request as playwright } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checked, login, register, uploadSource } from './feed-fixtures'
import { baseURL, dataRoot, fixture } from './settings'

type Author = { id: string; videoCount: number; followedByViewer: boolean }
type Sample = { durationMs: number; status: number; matched: boolean }
const client = await playwright.newContext({ baseURL })
const fixtureCount = 24
const samplesPerRoute = 1024
const concurrency = 8
const limit = 20
const now = new Date()
const timestamp = now.toISOString().replace(/[-:.]/g, '')
const directory = join(dataRoot, 'benchmarks', `discovery-${timestamp}`)
const query = `发现压测${randomUUID().slice(0, 8)}`
const topic = `话题${randomUUID().slice(0, 8)}`
const bytes = readFileSync(fixture('preview.mp4'))
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const save = (name: string, value: unknown) => writeFileSync(join(directory, name), JSON.stringify(value, null, 2))
const uploads: { videoId: string; headers: Record<string, string> }[] = []
mkdirSync(directory, { recursive: true })

const percentile = (sorted: number[], fraction: number) => Number(sorted[Math.ceil(sorted.length * fraction) - 1]?.toFixed(2))
const results: unknown[] = []
let resetFollow: (() => Promise<unknown>) | undefined
try {
  const creator = await login(client)
  const viewer = await login(client, 'viewer')
  const author = await checked<Author>(await client.get('/api/v1/authors/creator', { headers: viewer }))
  const link = `/api/v1/me/following/${author.id}`
  await checked(await client.put(link, { headers: viewer }))
  resetFollow = () => client[author.followedByViewer ? 'put' : 'delete'](link, { headers: viewer })

  for (let start = 0; start < fixtureCount; start += 8) {
    await Promise.all(Array.from({ length: 8 }, async (_, index) => {
      const sequence = start + index
      const headers = sequence % 2 === 0 ? creator : viewer
      const tag = sequence < 16 ? ` #${topic}` : ''
      const { videoId } = await register(client, headers, `${query} ${sequence}${tag}`)
      uploads.push({ videoId, headers })
      await uploadSource(client, headers, videoId, bytes)
      await checked(await client.put(`/api/v1/videos/${videoId}/publication`, { headers }))
    }))
  }
  const expires = Date.now() + 40_000
  let settled = false
  while (!settled && Date.now() < expires) {
    const states = await Promise.all(uploads.map(async ({ videoId, headers }) => {
      const response = await client.get(`/api/v1/videos/${videoId}/processing`, { headers })
      const status = (await checked<{ status: string }>(response)).status
      await response.dispose()
      return status
    }))
    if (states.includes('FAILED')) throw new Error('A discovery fixture failed media processing.')
    settled = states.every((status) => status === 'READY')
    if (!settled) await pause(350)
  }
  if (!settled) throw new Error('Discovery fixtures did not finish before measurement.')

  const authored = await checked<Author>(await client.get('/api/v1/authors/creator'))
  const other = await checked<Author>(await client.get('/api/v1/authors/viewer'))
  save('metadata.json', {
    startedAt: now.toISOString(), baseURL, fixtureCount, taggedFixtureCount: 16,
    creatorPublicVideos: authored.videoCount, viewerPublicVideos: other.videoCount, query, topic,
    limit, samplesPerRoute, concurrency, warmsPerRoute: 64,
    apiImage: execFileSync('docker', ['inspect', '--format', '{{.Image}}', 'mediaflow-release-test-api-1'],
      { windowsHide: true, encoding: 'utf8' }).trim(),
  })

  const routes = [
    { name: 'latest', path: `/feed?limit=${limit}`, ok: (data: any) => data.items?.length === limit },
    { name: 'author', path: '/authors/creator', ok: (data: any) => data.username === 'creator' && data.videoCount === authored.videoCount },
    { name: 'author_videos', path: `/authors/creator/videos?limit=${limit}`,
      ok: (data: any) => data.items?.length === limit && data.items.every((item: any) => item.authorId === author.id) },
    { name: 'following', path: `/feed/following?limit=${limit}`, headers: viewer,
      ok: (data: any) => data.items?.length === limit && data.items.every((item: any) => item.authorId === author.id) },
    { name: 'search', path: `/discovery/search?q=${encodeURIComponent(query)}&limit=${limit}`,
      ok: (data: any) => data.videos?.length === limit && data.nextCursor
        && data.videos.every((item: any) => item.title.includes(query)) },
    { name: 'topic', path: `/discovery/topics/${encodeURIComponent(topic)}?limit=${limit}`,
      ok: (data: any) => data.videoCount === 16 && data.items?.length === 16
        && data.items.every((item: any) => item.tags.includes(topic)) },
    { name: 'trending', path: `/discovery/trending?limit=${limit}`,
      ok: (data: any) => Array.isArray(data) && data.length === limit },
  ]
  for (const route of routes) {
    async function sampleBatch(count: number) {
      const samples: Sample[] = []
      const start = performance.now()
      await Promise.all(Array.from({ length: concurrency }, async (_, offset) => {
        for (let index = offset; index < count; index += concurrency) {
          const began = performance.now()
          try {
            const response = await fetch(`${baseURL}/api/v1${route.path}`, { headers: route.headers })
            const body = await response.json()
            samples[index] = { durationMs: performance.now() - began, status: response.status,
              matched: response.ok && Boolean(route.ok(body)) }
          } catch {
            samples[index] = { durationMs: performance.now() - began, status: 0, matched: false }
          }
        }
      }))
      return { samples, durationMs: performance.now() - start }
    }
    await sampleBatch(64)
    const { samples, durationMs } = await sampleBatch(samplesPerRoute)
    save(`${route.name}.samples.json`, samples)
    const successful = samples.filter(({ matched }) => matched).map(({ durationMs }) => durationMs).sort((a, b) => a - b)
    results.push({
      route: route.name, attempts: samples.length, successful: successful.length,
      requestsPerSecond: Number((successful.length * 1000 / durationMs).toFixed(2)),
      p95Ms: percentile(successful, .95), p99Ms: percentile(successful, .99),
    })
    if (successful.length !== samplesPerRoute) process.exitCode = 1
  }
  save('summary.json', results)
  console.log(directory)
  console.log(JSON.stringify(results, null, 2))
} finally {
  await resetFollow?.()
  for (const { videoId, headers } of uploads) await client.delete(`/api/v1/videos/${videoId}/publication`, { headers })
  await client.dispose()
}
