import { request } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CommentPage, CreatedComment } from '../src/api'
import { checked, login, publishFixture } from './feed-fixtures'
import { baseURL, dataRoot, fixture } from './settings'

type Sample = { worker: number; index: number; status: number | null; ms: number; ok: boolean }
const started = new Date()
const runId = started.toISOString().replace(/[-:.]/g, '')
const output = join(dataRoot, 'benchmarks', `comments-mysql-${runId}`)
const api = await request.newContext({ baseURL })
const creator = await login(api)
const viewer = await login(api, 'viewer')
const video = await publishFixture(api, creator, `评论基线 ${runId}`, fixture('preview.mp4'))
const endpoint = `/api/v1/feed/${video.videoId}/comments`

async function measure(name: string, workers: number, size: number, run: (worker: number, index: number) => Promise<Response>,
                       verify: (response: Response) => Promise<boolean>) {
  const begin = performance.now()
  const perWorker = await Promise.all(Array.from({ length: workers }, async (_, worker) => {
    const batch: Sample[] = []
    for (let index = 0; index < size; index++) {
      const start = performance.now()
      let status: number | null = null
      let ok = false
      try {
        const response = await run(worker, index)
        status = response.status
        ok = await verify(response)
      } catch {
        // Include request and parsing failures in the measured error rate.
      }
      batch.push({ worker, index, status, ms: performance.now() - start, ok })
    }
    return batch
  }))
  const samples = perWorker.flat()
  const elapsedSeconds = (performance.now() - begin) / 1000
  const times = samples.filter(sample => sample.ok).map(sample => sample.ms).sort((a, b) => a - b)
  const percentile = (part: number) => times.length ? Number(times[Math.ceil(times.length * part) - 1].toFixed(2)) : null
  writeFileSync(join(output, `${name}.json`), JSON.stringify(samples))
  return { name, concurrency: workers, samples: samples.length, successes: times.length,
    successfulPerSecond: Number((times.length / elapsedSeconds).toFixed(1)),
    p50Ms: percentile(.5), p95Ms: percentile(.95), p99Ms: percentile(.99) }
}

try {
  mkdirSync(output, { recursive: true })
  const apiImage = execFileSync('docker', ['inspect', '--format', '{{.Image}}', 'mediaflow-release-test-api-1'], {
    encoding: 'utf8', windowsHide: true,
  }).trim()
  writeFileSync(join(output, 'metadata.json'), JSON.stringify({ startedAt: started.toISOString(), baseURL, apiImage,
    mysql: '8.4', initialRoots: 64, readPageSize: 20, warmupPerWorker: 8 }, null, 2))
  const roots: string[] = []
  for (let index = 0; index < 64; index++) {
    const response = await api.post(endpoint, { headers: { ...creator, 'Idempotency-Key': randomUUID() },
      data: { content: `初始评论 ${index + 1}` } })
    roots.push((await checked<CreatedComment>(response)).comment.id)
  }
  const read = () => fetch(`${baseURL}${endpoint}?limit=20`, { signal: AbortSignal.timeout(10_000) })
  const verifyRead = async (response: Response) => {
    const data = await response.json() as CommentPage
    return response.status === 200 && data.items?.length === 20 && Boolean(data.nextCursor)
  }
  const write = (worker: number, index: number) => fetch(baseURL + endpoint, {
    method: 'POST', signal: AbortSignal.timeout(10_000),
    headers: { ...(worker < 2 ? creator : viewer), 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ content: `同步写入 ${worker + 1} / ${index + 1}`, parentId: worker % 2 ? roots[worker] : null }),
  })
  const verifyWrite = async (response: Response) => {
    const data = await response.json() as CreatedComment
    return response.status === 201 && Boolean(data.comment?.id) && data.comment.canDelete
  }
  const warmRead = await measure('read-warmup', 8, 8, read, verifyRead)
  const readResult = await measure('read', 8, 128, read, verifyRead)
  const warmWrite = await measure('write-warmup', 4, 8, write, verifyWrite)
  const writeResult = await measure('write', 4, 128, write, verifyWrite)
  const after = await checked<CommentPage>(await api.get(endpoint, { params: { limit: 1 } }))
  const expectedCount = 64 + warmWrite.successes + writeResult.successes
  if (after.commentCount !== expectedCount) throw new Error('Comment and reply count does not reconcile.')
  const summary = { read: readResult, write: writeResult, finalCount: after.commentCount }
  writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2))
  console.log(output)
  console.log(JSON.stringify(summary, null, 2))
  if ([warmRead, readResult, warmWrite, writeResult].some(run => run.samples !== run.successes)) process.exitCode = 1
} finally {
  try {
    await checked(await api.delete(`/api/v1/videos/${video.videoId}/publication`, { headers: creator }))
  } finally {
    await api.dispose()
  }
}

