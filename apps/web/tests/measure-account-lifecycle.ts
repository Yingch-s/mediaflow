import { request } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { benchmarkHost, benchmarkImages } from './benchmark-environment'
import { checked, register } from './feed-fixtures'
import { admin, moderationAccount, moderationAdmin } from './moderation-fixtures'
import { baseURL, dataRoot } from './settings'

const start = new Date()
const dir = join(dataRoot, 'benchmarks', 'account-lifecycle-load-' + start.toISOString().replace(/[-:.]/g, ''))
const api = await request.newContext({ baseURL, timeout: 10_000 })
const save = (name: string, data: unknown) => writeFileSync(join(dir, name + '.json'), JSON.stringify(data, null, 2))
const base = '/api/v1'

async function measure(name: string, count: number, concurrency: number, warmup: number, call: () => Promise<boolean>) {
  async function run(samples: number) {
    const started = performance.now()
    const results = await Promise.all(Array.from({ length: concurrency }, async (_, lane) => {
      const rows = []
      for (let index = lane; index < samples; index += concurrency) {
        const begin = performance.now()
        let ok = false
        try { ok = await call() } catch { /* Record the unsuccessful request without credentials. */ }
        rows.push({ index, ok, ms: performance.now() - begin })
      }
      return rows
    }))
    return { results: results.flat(), seconds: (performance.now() - started) / 1000 }
  }
  const warm = await run(warmup)
  save(name + '-warmup', warm.results)
  if (warm.results.some(row => !row.ok)) throw new Error('Warmup failed for ' + name)
  const { results, seconds } = await run(count)
  save(name, results)
  const times = results.filter(row => row.ok).map(row => row.ms).sort((a, b) => a - b)
  const percentile = (p: number) => times.length ? Number(times[Math.ceil(times.length * p) - 1].toFixed(2)) : null
  return { name, count, concurrency, warmup, successes: times.length,
    requestsPerSecond: Number((times.length / seconds).toFixed(2)), p95Ms: percentile(.95), p99Ms: percentile(.99) }
}

mkdirSync(dir, { recursive: true })
try {
  const [owner, appellant, reviewer] = await Promise.all([moderationAccount(api), moderationAccount(api), moderationAdmin(api)])
  const owned: string[] = []
  for (let index = 0; index < 16; index++) owned.push((await register(api, owner.headers, 'Export workload ' + index)).videoId)
  const other = await register(api, appellant.headers, 'Outside owner export')
  await checked(await api.post(admin + '/users/' + appellant.id + '/moderation', { headers: reviewer.headers,
    data: { action: 'SUSPEND', revision: 0, note: 'Account benchmark' } }))
  const appeal = base + '/auth/account-appeals'
  const receipt = await checked<{ id: string }>(await api.post(appeal, { data: { ...appellant.credentials, explanation: 'Benchmark' } }))
  save('metadata', { startedAt: start.toISOString(), baseURL, host: benchmarkHost(), ownedDrafts: owned.length,
    images: benchmarkImages(['api', 'web', 'mysql', 'redis', 'minio']) })
  const summary = [
    await measure('account-export', 512, 8, 32, async () => {
      const response = await fetch(baseURL + base + '/me/data-export', { headers: owner.headers, signal: AbortSignal.timeout(10_000) })
      if (!response.ok || !response.headers.get('content-disposition')?.includes('attachment')) return false
      const data = await response.json() as { profile: { id: string }; works: { id: string }[] }
      const actual = new Set(data.works.map(work => work.id))
      return data.profile.id === owner.id && actual.size === owned.length && owned.every(id => actual.has(id)) && !actual.has(other.videoId)
    }),
    await measure('appeal-status', 24, 4, 4, async () => {
      const response = await fetch(baseURL + appeal + '/status', { method: 'POST', signal: AbortSignal.timeout(10_000),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(appellant.credentials) })
      if (!response.ok) return false
      const data = await response.json() as { id: string; state: string }
      return data.id === receipt.id && data.state === 'OPEN'
    }),
  ]
  save('summary', summary)
  console.log(dir)
  console.log(JSON.stringify(summary, null, 2))
  if (summary.some(item => item.count !== item.successes)) process.exitCode = 1
} finally {
  await api.dispose()
}
