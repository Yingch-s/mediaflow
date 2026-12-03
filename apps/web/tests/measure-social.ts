import { request } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AccountProfile, FeedPage, Login } from '../src/api'
import { benchmarkHost, benchmarkImages } from './benchmark-environment'
import { checked, publishFixture } from './feed-fixtures'
import { baseURL, dataRoot, fixture } from './settings'

const started = new Date()
const output = join(dataRoot, 'benchmarks', `social-load-${started.toISOString().replace(/[-:.]/g, '')}`)
const api = await request.newContext({ baseURL })
const prefix = '/api/v1'
const conversations = `${prefix}/chat/conversations`
type Activity = { items: { type: string; videoPublicId?: string }[] }
type Message = { id: number; content: string }
type MessagePage = { items: Message[] }

async function createAccount() {
  const username = `bench_social_${randomUUID().slice(0, 10)}`
  const login = await checked<Login>(await api.post(`${prefix}/auth/register`, {
    data: { username, displayName: username, password: `Social benchmark ${randomUUID()}!` },
  }))
  const headers = { Authorization: `Bearer ${login.accessToken}` }
  const profile = await checked<AccountProfile>(await api.get(`${prefix}/me/profile`, { headers }))
  return { id: profile.id, headers }
}

type Workload = {
  name: string
  path: string
  headers: Record<string, string>
  concurrency: number
  requests: number
  warmup: number
  write?: boolean
  correct: (value: unknown, content: string) => boolean
}

async function sample(workload: Workload, count: number, phase: string) {
  const begin = performance.now()
  const workers = await Promise.all(Array.from({ length: workload.concurrency }, async (_, worker) => {
    const rows = []
    for (let index = worker; index < count; index += workload.concurrency) {
      const start = performance.now()
      const content = `Social benchmark ${phase} ${index}`
      let status = 0
      let ok = false
      let messageId: number | undefined
      try {
        const options: RequestInit = { headers: workload.headers, signal: AbortSignal.timeout(6000) }
        if (workload.write) {
          options.method = 'POST'
          options.body = JSON.stringify({ content })
          options.headers = { ...workload.headers, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }
        }
        const result = await fetch(`${baseURL}${workload.path}`, options)
        status = result.status
        const body = await result.json()
        ok = status === (workload.write ? 201 : 200) && workload.correct(body, content)
        if (ok && workload.write) messageId = (body as Message).id
      } catch {
        // Keep failed requests in the measured sample.
      }
      rows.push({ index, status, ok, ms: performance.now() - start, messageId })
    }
    return rows
  }))
  return { samples: workers.flat(), seconds: (performance.now() - begin) / 1000 }
}

try {
  const [viewer, creator] = await Promise.all([createAccount(), createAccount()])
  const clip = await publishFixture(api, creator.headers, `Social benchmark ${randomUUID()}`, fixture('preview.mp4'))
  try {
    await checked(await api.put(`${prefix}/me/following/${creator.id}`, { headers: viewer.headers }))
    await checked(await api.put(`${prefix}/me/following/${viewer.id}`, { headers: creator.headers }))
    await checked(await api.put(`${prefix}/feed/${clip.videoId}/likes`, { headers: viewer.headers }))
    const thread = await checked<{ id: number }>(await api.post(`${conversations}/direct/${creator.id}`, { headers: viewer.headers }))
    const path = `${conversations}/${thread.id}/messages`
    const write: Workload = { name: 'chat-send', path, headers: viewer.headers, concurrency: 4, requests: 128, warmup: 16, write: true,
      correct: (data, content) => (data as Message)?.content === content && Number.isSafeInteger((data as Message).id) }
    const seed = await sample(write, 32, 'seed')
    if (seed.samples.some(row => !row.ok)) throw new Error('Failed to seed the chat history.')
    const workloads: Workload[] = [
      { name: 'friends-feed', path: `${prefix}/feed/friends?limit=20`, headers: viewer.headers, concurrency: 8, requests: 512, warmup: 64,
        correct: value => (value as FeedPage)?.items.some(item => item.videoId === clip.videoId) },
      { name: 'activity-inbox', path: `${prefix}/notifications?filter=likes&size=20`, headers: creator.headers, concurrency: 8,
        requests: 512, warmup: 64, correct: value => (value as Activity)?.items.some(item => item.type === 'VIDEO_LIKE' && item.videoPublicId === clip.videoId) },
      { name: 'chat-history', path: `${path}?limit=20`, headers: creator.headers, concurrency: 8, requests: 512, warmup: 64,
        correct: value => (value as MessagePage)?.items.length === 20 },
      write,
    ]
    mkdirSync(output, { recursive: true })
    writeFileSync(join(output, 'metadata.json'), JSON.stringify({ startedAt: started.toISOString(), baseURL,
      host: benchmarkHost(), images: benchmarkImages(['api', 'web', 'mysql', 'redis']),
      workloads: workloads.map(({ name, concurrency, requests, warmup }) => ({ name, concurrency, requests, warmup })),
    }, null, 2))
    const summary = []
    for (const workload of workloads) {
      const warmup = await sample(workload, workload.warmup, 'warmup')
      if (warmup.samples.some(row => !row.ok)) throw new Error(`Warmup failed for ${workload.name}.`)
      const { samples, seconds } = await sample(workload, workload.requests, 'measured')
      const successful = samples.filter(row => row.ok).map(row => row.ms).sort((a, b) => a - b)
      const quantile = (p: number) => successful.length ? Number(successful[Math.ceil(p * successful.length) - 1].toFixed(2)) : null
      summary.push({ name: workload.name, requests: samples.length, successes: successful.length,
        requestsPerSecond: Number((successful.length / seconds).toFixed(1)), p95Ms: quantile(.95), p99Ms: quantile(.99) })
      writeFileSync(join(output, `${workload.name}.json`), JSON.stringify(samples))
      if (workload.write && new Set(samples.filter(row => row.ok).map(row => row.messageId)).size !== successful.length) {
        throw new Error('Message sequences were reused.')
      }
    }
    const unread = await checked<{ count: number }>(await api.get(`${prefix}/chat/unread-count`, { headers: creator.headers }))
    if (unread.count !== 32 + write.warmup + write.requests) throw new Error(`Unexpected unread count: ${unread.count}`)
    writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2))
    console.log(output)
    console.log(JSON.stringify(summary, null, 2))
    if (summary.some(row => row.requests !== row.successes)) process.exitCode = 1
  } finally {
    await checked(await api.delete(`${prefix}/videos/${clip.videoId}/publication`, { headers: creator.headers }))
  }
} finally {
  await api.dispose()
}
