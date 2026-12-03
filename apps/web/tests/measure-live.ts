import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { benchmarkHost, benchmarkImages } from './benchmark-environment'
import { baseURL, dataRoot } from './settings'

const key = ['publishReadyMs', 'firstFrameMs', 'archiveReadyMs', 'replayFirstFrameMs'] as const
type Sample = Record<typeof key[number], number>
const started = new Date()
const samples = Number(process.argv[2] ?? '10')
if (!Number.isInteger(samples) || samples < 1) throw new Error('Specify a positive number of live sessions.')
const folder = join(dataRoot, 'benchmarks', 'live-load-' + started.toISOString().replace(/[-:.]/g, ''))
mkdirSync(folder, { recursive: true })
const json = (file: string, data: unknown) => writeFileSync(join(folder, file), JSON.stringify(data, null, 2))
json('metadata.json', { startedAt: started.toISOString(), baseURL, host: benchmarkHost(), sessions: samples, concurrency: 1,
  images: benchmarkImages(['api', 'web', 'worker', 'live', 'mysql', 'minio']) })

const cli = createRequire(import.meta.url).resolve('@playwright/test/cli')
const child = spawn(process.execPath, [cli, 'test', 'live.spec.ts', '--grep', 'actual browser',
  '--repeat-each', String(samples), '--workers', '1', '--output', join(folder, 'browser-results')],
{ windowsHide: true, env: { ...process.env, FORCE_COLOR: '0' } })
let output = ''
child.stdout.on('data', chunk => { output += String(chunk); process.stdout.write(chunk) })
child.stderr.on('data', chunk => { output += String(chunk); process.stderr.write(chunk) })
const code = await new Promise<number | null>((resolve, reject) => {
  child.on('error', reject)
  child.on('close', resolve)
})
writeFileSync(join(folder, 'playwright.txt'), output)
const rows = output.split(/\r?\n/).filter(line => line.startsWith('{"publishReadyMs":')).map(line => JSON.parse(line) as Sample)
json('samples.json', rows)
const summary = key.map(metric => {
  const values = rows.map(row => row[metric]).sort((left, right) => left - right)
  const percentile = (q: number) => values.length ? Number(values[Math.ceil(values.length * q) - 1].toFixed(2)) : null
  return { metric, p50Ms: percentile(.5), p95Ms: percentile(.95), maxMs: percentile(1) }
})
json('summary.json', { expected: samples, success: rows.length, summary })
console.log(folder)
console.log(JSON.stringify({ expected: samples, success: rows.length, summary }, null, 2))
if (code !== 0 || rows.length !== samples) process.exitCode = 1
