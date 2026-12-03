import { request } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { benchmarkHost, benchmarkImages } from './benchmark-environment'
import { checked } from './feed-fixtures'
import { moderationAccount } from './moderation-fixtures'
import { baseURL, dataRoot, fixture } from './settings'

const started = new Date()
const output = join(dataRoot, 'benchmarks', 'chat-attachments-load-' + started.toISOString().replace(/[-:.]/g, ''))
const bytes = readFileSync(fixture('preview.mp4'))
const sha = (content: Buffer) => createHash('sha256').update(content).digest('base64')
const digest = sha(bytes)
const manifest = { mediaType: 'video/mp4', fileName: 'benchmark.mp4', sizeBytes: bytes.length, sha256: digest }
const api = await request.newContext({ baseURL, timeout: 10_000 })
const save = (name: string, data: unknown) => writeFileSync(join(output, name + '.json'), JSON.stringify(data, null, 2))
const idempotency = (headers: Record<string, string>) => ({ ...headers, 'Idempotency-Key': randomUUID() })
type Grant = { id: string; uploadUrl: string; requiredHeaders: Record<string, string[]> }
type Message = { id: number; attachment?: { id: string; sizeBytes: number; mediaType: string } }

async function measure(name: string, scenarios: number, concurrency: number, warmup: number, call: (index: number) => Promise<boolean>) {
  async function sample(start: number, count: number) {
    const began = performance.now()
    const lanes = await Promise.all(Array.from({ length: concurrency }, async (_, lane) => {
      const rows = []
      for (let index = start + lane; index < start + count; index += concurrency) {
        const before = performance.now()
        let ok = false
        try { ok = await call(index) } catch { /* Record failed samples without signing credentials. */ }
        rows.push({ index, ok, ms: performance.now() - before })
      }
      return rows
    }))
    return { rows: lanes.flat(), seconds: (performance.now() - began) / 1000 }
  }
  const heated = await sample(0, warmup)
  save(name + '-warmup', heated.rows)
  if (heated.rows.some(row => !row.ok)) throw new Error('Warmup failed for ' + name)
  const { rows, seconds } = await sample(warmup, scenarios)
  save(name, rows)
  const times = rows.filter(row => row.ok).map(row => row.ms).sort((a, b) => a - b)
  const percentile = (p: number) => times.length ? Number(times[Math.ceil(times.length * p) - 1].toFixed(2)) : null
  return { name, scenarios, concurrency, warmup, successes: times.length,
    successesPerSecond: Number((times.length / seconds).toFixed(2)), p95Ms: percentile(.95), p99Ms: percentile(.99) }
}

mkdirSync(output, { recursive: true })
try {
  const [owner, receiver] = await Promise.all([moderationAccount(api), moderationAccount(api)])
  const conversations = '/api/v1/chat/conversations'
  const thread = await checked<{ id: number }>(await api.post(conversations + '/direct/' + receiver.id, { headers: owner.headers }))
  const path = conversations + '/' + thread.id
  await checked(await api.post(path + '/messages', { headers: idempotency(owner.headers), data: { content: 'Benchmark thread' } }))
  if ((await api.post(path + '/accept', { headers: receiver.headers })).status() !== 204) throw new Error('Could not accept fixture conversation.')
  save('metadata', { startedAt: started.toISOString(), baseURL, host: benchmarkHost(), bytes: bytes.length,
    images: benchmarkImages(['api', 'web', 'mysql', 'redis', 'minio']) })
  const ids: string[] = []
  const delivery = await measure('reserve-upload-send', 64, 4, 8, async index => {
    const grant = await checked<Grant>(await api.post(path + '/attachments', { headers: idempotency(owner.headers), data: manifest }))
    const headers = Object.fromEntries(Object.entries(grant.requiredHeaders).map(([key, values]) => [key, values.join(', ')]))
    const upload = await api.put(grant.uploadUrl, { headers, data: bytes })
    if (upload.status() !== 200) return false
    await upload.dispose()
    const message = await checked<Message>(await api.post(path + '/messages', {
      headers: idempotency(owner.headers), data: { attachmentId: grant.id },
    }))
    if (message.attachment?.id !== grant.id || message.attachment.sizeBytes !== bytes.length) return false
    ids[index] = grant.id
    return true
  })
  if (new Set(ids.filter(Boolean)).size !== delivery.successes + delivery.warmup) throw new Error('Message attachments were not unique.')
  const history = await measure('conversation-history', 256, 8, 32, async () => {
    const page = await checked<{ items: Message[] }>(await api.get(path + '/messages?limit=20', { headers: receiver.headers }))
    return page.items.length === 20 && page.items.every(row => row.attachment?.mediaType === 'video/mp4')
  })
  const downloads = await measure('authorized-download', 256, 8, 32, async index => {
    const result = await api.get(path + '/attachments/' + ids[index % ids.length], { headers: receiver.headers })
    const ok = result.ok() && result.headers()['content-type'] === 'video/mp4' && sha(await result.body()) === digest
    await result.dispose()
    return ok
  })
  const summary = [delivery, history, downloads]
  save('summary', summary)
  console.log(output)
  console.log(JSON.stringify(summary, null, 2))
  if (summary.some(item => item.scenarios !== item.successes)) process.exitCode = 1
} finally {
  await api.dispose()
}
