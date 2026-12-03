import { request } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { benchmarkHost, benchmarkImages } from './benchmark-environment'
import { checked, login } from './feed-fixtures'
import { baseURL, dataRoot, password } from './settings'
import type { AccountProfile, Login } from '../src/api'

const started = new Date()
const stamp = started.toISOString().replace(/[-:.]/g, '')
const output = join(dataRoot, 'benchmarks', `accounts-load-${stamp}`)
const api = await request.newContext({ baseURL })
const creator = await login(api)
const access = await checked<Login>(await api.post('/api/v1/auth/login', {
  data: { username: 'mediaflow-admin', password: password('admin') },
}))
const admin = { Authorization: `Bearer ${access.accessToken}` }
const workloads = [
  { name: 'profile', path: '/api/v1/me/profile', headers: creator, concurrency: 8, requests: 1024, warmup: 96,
    correct: (value: unknown) => (value as AccountProfile)?.role === 'USER' },
  { name: 'monitor', path: '/api/v1/admin/monitor?minutes=5', headers: admin, concurrency: 4, requests: 256, warmup: 32,
    correct: (value: unknown) => (value as { summary?: { apiUp?: number } })?.summary?.apiUp === 1 },
]

async function sample(workload: typeof workloads[number], count: number) {
  const started = performance.now()
  const workers = await Promise.all(Array.from({ length: workload.concurrency }, async (_, worker) => {
    const samples = []
    for (let index = worker; index < count; index += workload.concurrency) {
      const begin = performance.now()
      let status = 0
      let ok = false
      try {
        const result = await fetch(`${baseURL}${workload.path}`, { headers: workload.headers, signal: AbortSignal.timeout(6000) })
        status = result.status
        ok = result.ok && workload.correct(await result.json())
      } catch {
        // Keep failed requests in the recorded sample.
      }
      samples.push({ index, ms: performance.now() - begin, status, ok })
    }
    return samples
  }))
  return { samples: workers.flat(), seconds: (performance.now() - started) / 1000 }
}

try {
  mkdirSync(output, { recursive: true })
  writeFileSync(join(output, 'metadata.json'), JSON.stringify({ startedAt: started.toISOString(), baseURL,
    host: benchmarkHost(), images: benchmarkImages(['api', 'web', 'mysql', 'prometheus']),
    workloads: workloads.map(({ name, path, concurrency, requests, warmup }) => ({ name, path, concurrency, requests, warmup })),
  }, null, 2))
  const summary = []
  for (const workload of workloads) {
    if ((await sample(workload, workload.warmup)).samples.some(row => !row.ok)) throw new Error(`Warmup failed for ${workload.name}.`)
    const { samples, seconds } = await sample(workload, workload.requests)
    const successful = samples.filter(row => row.ok).map(row => row.ms).sort((a, b) => a - b)
    const quantile = (p: number) => successful.length ? Number(successful[Math.ceil(p * successful.length) - 1].toFixed(2)) : null
    summary.push({ name: workload.name, requests: samples.length, successes: successful.length,
      requestsPerSecond: Number((successful.length / seconds).toFixed(1)), p95Ms: quantile(.95), p99Ms: quantile(.99) })
    writeFileSync(join(output, `${workload.name}.json`), JSON.stringify(samples))
  }
  writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2))
  console.log(output)
  console.log(JSON.stringify(summary, null, 2))
  if (summary.some(row => row.requests !== row.successes)) process.exitCode = 1
} finally {
  await api.dispose()
}
