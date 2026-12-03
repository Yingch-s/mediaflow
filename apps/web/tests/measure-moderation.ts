import { request } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { benchmarkHost, benchmarkImages } from './benchmark-environment'
import { checked } from './feed-fixtures'
import { admin, moderationAccount, moderationAdmin, publishedPhoto, reportPath, resolutionPath } from './moderation-fixtures'
import { album, publishedWork } from './photo-fixtures'
import { baseURL, dataRoot } from './settings'

const started = new Date()
const folder = join(dataRoot, 'benchmarks', `moderation-load-${started.toISOString().replace(/[-:.]/g, '')}`)
const api = await request.newContext({ baseURL, timeout: 10000 })
const metrics: object[] = []
const save = (name: string, value: unknown) => writeFileSync(join(folder, name + '.json'), JSON.stringify(value, null, 2))
type Check = { ok: boolean; status: number; visibilityMs?: number }

async function measure(name: string, count: number, lanes: number, warmup: number, call: (index: number) => Promise<Check>) {
  async function load(first: number, amount: number) {
    const started = performance.now()
    const samples = await Promise.all(Array.from({ length: lanes }, async (_, lane) => {
      const rows = []
      for (let index = first + lane; index < first + amount; index += lanes) {
        const clock = performance.now()
        let outcome: Check = { ok: false, status: 0 }
        try {
          outcome = await call(index)
        } catch {
          // Include transport and assertion failures without logging API credentials or signed URLs.
        }
        rows.push({ index, ...outcome, ms: performance.now() - clock })
      }
      return rows
    }))
    return { rows: samples.flat(), elapsed: (performance.now() - started) / 1000 }
  }

  const heated = await load(0, warmup)
  if (heated.rows.some(row => !row.ok)) {
    save(name + '-warmup', heated.rows)
    throw new Error('Warmup failed for ' + name)
  }
  const { rows, elapsed } = await load(warmup, count)
  save(name, rows)
  const successful = rows.filter(row => row.ok)
  const times = successful.map(row => row.ms).sort((a, b) => a - b)
  const visibility = successful.flatMap(row => row.visibilityMs === undefined ? [] : [row.visibilityMs]).sort((a, b) => a - b)
  const percentile = (values: number[], p: number) => values.length ? Number(values[Math.ceil(p * values.length) - 1].toFixed(2)) : null
  metrics.push({ name, count, concurrency: lanes, warmup, successes: successful.length, perSecond: Number((successful.length / elapsed).toFixed(1)),
    p95Ms: percentile(times, .95), p99Ms: percentile(times, .99),
    ...(visibility.length ? { visibilityP99Ms: percentile(visibility, .99) } : {}) })
  if (count !== successful.length) throw new Error('Measurement validation failed for ' + name)
}

try {
  const [author, reporter, reviewer] = await Promise.all([moderationAccount(api), moderationAccount(api), moderationAdmin(api)])
  const works: string[] = []
  const reports: string[] = []
  mkdirSync(folder, { recursive: true })
  save('metadata', { startedAt: started.toISOString(), baseURL, host: benchmarkHost(),
    images: benchmarkImages(['api', 'web', 'mysql', 'redis', 'minio']), seedWorks: 40 })
  try {
    for (let index = 0; index < 40; index++) {
      works.push(await publishedPhoto(api, author.headers, 'Synthetic moderation sample ' + index))
    }
    await measure('report-submit', 32, 4, 8, async index => {
      const response = await api.post(reportPath(works[index]), { headers: reporter.headers, data: { reason: 'Synthetic report' } })
      const result = await response.json() as { id?: string }
      if (response.status() === 202 && result.id) reports[index] = result.id
      return { status: response.status(), ok: Boolean(reports[index]) }
    })
    if (new Set(reports).size !== works.length) throw new Error('Report IDs were not unique across works.')
    const queuePath = '/moderation/reports?state=OPEN&size=50'
    const read = (path: string) => fetch(baseURL + admin + path, { headers: reviewer.headers, signal: AbortSignal.timeout(10000) })
    await measure('report-queue', 512, 8, 64, async () => {
      const response = await read(queuePath)
      const result = await response.json() as { items: { id: string; state: string }[] }
      const visible = new Set(result.items.filter(item => item.state === 'OPEN').map(item => item.id))
      return { status: response.status, ok: response.ok && reports.every(id => visible.has(id)) }
    })
    await measure('take-down-and-read', 32, 4, 8, async index => {
      const response = await api.post(resolutionPath(reports[index]), { headers: reviewer.headers,
        data: { action: 'TAKE_DOWN', note: 'Synthetic decision' } })
      const result = await response.json() as { id: string; state: string }
      const confirmed = performance.now()
      const gallery = await api.get(album(works[index]))
      return { status: response.status(), ok: response.ok() && result.id === reports[index] && result.state === 'TAKEN_DOWN' && gallery.status() === 404,
        visibilityMs: performance.now() - confirmed }
    })
    await measure('audit-history', 256, 8, 32, async index => {
      const work = works[index % works.length]
      const response = await read('/moderation/actions?targetType=WORK&targetId=' + work)
      const result = await response.json() as { items: { reportId: string; action: string }[]; total: number }
      return { status: response.status, ok: response.ok && result.total === 1 && result.items[0]?.action === 'WORK_REMOVED'
        && result.items[0].reportId === reports[index % reports.length] }
    })
    save('summary', metrics)
    console.log(folder)
    console.log(JSON.stringify(metrics, null, 2))
  } finally {
    for (const work of works) await checked(await api.delete(publishedWork(work), { headers: author.headers }))
  }
} finally {
  await api.dispose()
}
