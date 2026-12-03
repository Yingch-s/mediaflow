import { request } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AccountProfile, CreatedComment } from '../src/api'
import { benchmarkHost, benchmarkImages } from './benchmark-environment'
import { checked, publishFixture } from './feed-fixtures'
import { baseURL, dataRoot, fixture } from './settings'

const started = new Date()
const output = join(dataRoot, 'benchmarks', `studio-comments-load-${started.toISOString().replace(/[-:.]/g, '')}`)
const api = await request.newContext({ baseURL })
const prefix = '/api/v1'
const studio = prefix + '/studio/comments'
const summaries: { name: string; count: number; concurrency: number; warmup: number; successes: number;
  requestsPerSecond: number; p95Ms: number | null; p99Ms: number | null }[] = []
type Item = { id: string; content: string; repliedByCreator: boolean; heartedByCreator: boolean }
type CommentPage = { items: Item[] }

async function createAccount() {
  const username = `bench_discuss_${randomUUID().slice(0, 10)}`
  const session = await checked<{ accessToken: string }>(await api.post(prefix + '/auth/register', {
    data: { username, displayName: username, password: `Studio comments benchmark ${randomUUID()}!` },
  }))
  const headers = { Authorization: 'Bearer ' + session.accessToken }
  const profile = await checked<AccountProfile>(await api.get(prefix + '/me/profile', { headers }))
  return { id: profile.id, headers }
}

async function measure<T>(name: string, count: number, concurrency: number, warmup: number, call: (index: number) => Promise<Response>,
                          verify: (body: T, index: number) => boolean) {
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
          ok = status === 200 && verify(await response.json(), index)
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
  const [creator, viewer] = await Promise.all([createAccount(), createAccount()])
  const clips: Awaited<ReturnType<typeof publishFixture>>[] = []
  try {
    for (const name of ['前章', '后章']) clips.push(await publishFixture(api, creator.headers, '评论样片 ' + name, fixture('preview.mp4')))
    await checked(await api.put(`${prefix}/me/following/${creator.id}`, { headers: viewer.headers }))
    const commentIds: string[] = []
    for (const clip of clips) {
      for (let index = 0; index < 40; index++) {
        const result = await checked<CreatedComment>(await api.post(`${prefix}/feed/${clip.videoId}/comments`, {
          headers: { ...viewer.headers, 'Idempotency-Key': randomUUID() }, data: { content: `评论样本% ${index}` },
        }))
        commentIds.push(result.comment.id)
      }
    }
    const clip = clips[0]
    const reply = await checked<CreatedComment>(await api.post(studio + '/' + clip.videoId, {
      headers: { ...creator.headers, 'Idempotency-Key': randomUUID() },
      data: { content: '计量样本 创作者回复', parentId: commentIds[0] },
    }))
    const read = (filters: Record<string, string>) => () =>
      fetch(baseURL + studio + '?' + new URLSearchParams(filters), { headers: creator.headers, signal: AbortSignal.timeout(6000) })
    mkdirSync(output, { recursive: true })
    writeFileSync(join(output, 'metadata.json'), JSON.stringify({ startedAt: started.toISOString(), baseURL,
      host: benchmarkHost(), images: benchmarkImages(['api', 'web', 'mysql', 'redis']), works: 2, roots: 80, replies: 1 }, null, 2))
    await measure<CommentPage>('all-comments', 512, 8, 64, read({ limit: '20' }), value => value.items.length === 20)
    await measure<CommentPage>('filtered-comments', 512, 8, 64, read({
      postedBy: 'followers', replyStatus: 'unreplied', followerBands: 'lt5k', query: '评论样本%', limit: '20',
    }), value => value.items.length === 20 && value.items.every(item => !item.repliedByCreator && item.content.includes('评论样本%')))
    await measure<CommentPage>('discussion', 256, 8, 32, read({ videoId: clip.videoId, thread: commentIds[0] }),
      value => value.items.map(item => item.id).join(',') === [reply.comment.id, commentIds[0]].join(','))
    const positive = (index: number) => Math.floor(index / 4) % 2 === 0
    await measure<{ heartedByCreator: boolean }>('creator-heart', 128, 4, 16, index => fetch(
      `${baseURL}${studio}/${clip.videoId}/${commentIds[index % 4]}/heart`,
      { method: positive(index) ? 'PUT' : 'DELETE', headers: creator.headers, signal: AbortSignal.timeout(6000) },
    ), (value, index) => value.heartedByCreator === positive(index))
    for (const thread of commentIds.slice(0, 4)) {
      const response = await read({ videoId: clip.videoId, thread })()
      const data: CommentPage = await response.json()
      if (!response.ok || data.items.find(item => item.id === thread)?.heartedByCreator !== false) {
        throw new Error('The final creator heart state did not match.')
      }
    }
    writeFileSync(join(output, 'summary.json'), JSON.stringify(summaries, null, 2))
    console.log(output)
    console.log(JSON.stringify(summaries, null, 2))
    if (summaries.some(row => row.successes !== row.count)) process.exitCode = 1
  } finally {
    for (const clip of clips) await checked(await api.delete(`${prefix}/videos/${clip.videoId}/publication`, { headers: creator.headers }))
  }
} finally {
  await api.dispose()
}
