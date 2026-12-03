import { request as playwright } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { checked, login, register, uploadSource } from './feed-fixtures'
import type { MediaJobStatus } from '../src/api'
import { baseURL, dataRoot, fixture } from './settings'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const testProject = 'mediaflow-release-test'
const broker = `${testProject}-kafka-1`
const group = 'mediaflow-worker-v1'
const topic = 'media.transcode.requested.v1'
const compose = ['compose', '--file', 'deploy/compose.yml', '--env-file', join(dataRoot, `${testProject}.env`),
  '--project-name', testProject, '--profile', 'studio']
const batchSize = 12
const maximumWaitMs = 150_000
const now = new Date()
const tag = now.toISOString().replace(/[-:.]/g, '')
const directory = join(dataRoot, 'benchmarks', `transcode-${tag}`)
const bytes = readFileSync(fixture('transcode.mp4'))
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const docker = (...args: string[]) => execFileSync('docker', args, {
  encoding: 'utf8', cwd: root, windowsHide: true, timeout: 90_000,
}).trim()
const write = (name: string, data: unknown) => writeFileSync(join(directory, name), JSON.stringify(data, null, 2))

function readGroup(mode: 'members' | 'offsets') {
  return docker('exec', broker, '/opt/kafka/bin/kafka-consumer-groups.sh', '--bootstrap-server', 'localhost:9092',
    '--group', group, '--describe', `--${mode}`).split(/\r?\n/)
}

function lag() {
  return readGroup('offsets')
    .map((row) => row.trim().split(/\s+/))
    .filter((fields) => fields[0] === group && fields[1] === topic)
    .reduce((sum, fields) => sum + (Number(fields[5]) || 0), 0)
}

async function scale(workers: number) {
  docker(...compose, 'up', '--detach', '--no-deps', '--no-build', '--wait', '--wait-timeout', '50',
    '--scale', `worker=${workers}`, 'worker')
  const deadline = Date.now() + 40_000
  while (Date.now() < deadline) {
    const members = readGroup('members').map((row) => row.trim().split(/\s+/))
      .filter((fields) => fields[0] === group && Number(fields[4]) > 0)
    if (members.length === workers && lag() === 0) return
    await sleep(800)
  }
  throw new Error(`Worker group did not settle at ${workers} healthy members with no backlog.`)
}

const client = await playwright.newContext({ baseURL })
type Sample = MediaJobStatus & { workers: number; round: number; videoId: string; uploadAndConfirmMs: number }
type Batch = { workers: number; round: number; durationSeconds: number; successful: number; lagAfterUploads: number }
const samples: Sample[] = []
const batches: Batch[] = []
mkdirSync(directory, { recursive: true })
try {
  const auth = await login(client)
  write('metadata.json', {
    startedAt: now.toISOString(), docker: docker('info', '--format', '{{.ServerVersion}} / {{.Architecture}} / {{.NCPU}} CPUs'),
    videosPerBatch: batchSize, roundsPerGroup: 2, sourceBytes: bytes.length, sourceDurationSeconds: 10,
    workerImage: docker('inspect', '--format', '{{.Image}}', `${testProject}-worker-1`),
    apiImage: docker('inspect', '--format', '{{.Image}}', `${testProject}-api-1`),
    kafkaImage: docker('inspect', '--format', '{{.Image}}', broker),
    ffmpeg: docker('exec', `${testProject}-worker-1`, 'ffmpeg', '-version').split(/\r?\n/)[0],
  })
  for (const [round, groupSizes] of [[1, [1, 2]], [2, [2, 1]]] as const) {
    for (const workers of groupSizes) {
      await scale(workers)
      const titles = Array.from({ length: batchSize }, (_, index) => `Transcode measure ${tag} ${round}/${workers}/${index}`)
      const accounts = await Promise.all(titles.map((title) => register(client, auth, title)))
      const works = await Promise.all(accounts.map(async ({ videoId }) => {
        const started = performance.now()
        await uploadSource(client, auth, videoId, bytes)
        return { videoId, uploadAndConfirmMs: Number((performance.now() - started).toFixed(2)) }
      }))
      const lagAfterUploads = lag()
      const pending = new Map(works.map((work) => [work.videoId, work]))
      const deadline = Date.now() + maximumWaitMs
      const finished: Sample[] = []
      while (pending.size && Date.now() < deadline) {
        const states = await Promise.all([...pending.values()].map(async (work) => {
          const response = await client.get(`/api/v1/videos/${work.videoId}/processing`, { headers: auth })
          const state = await checked<MediaJobStatus>(response)
          await response.dispose()
          return { ...state, ...work, round, workers }
        }))
        for (const state of states) {
          if (state.status !== 'READY' && state.status !== 'FAILED') continue
          pending.delete(state.videoId)
          finished.push(state)
        }
        if (pending.size > 0) await sleep(600)
      }
      samples.push(...finished)
      write('samples.json', samples)
      if (pending.size > 0) throw new Error(`Jobs without a terminal state: ${pending.size}`)
      const first = Math.min(...finished.map(({ queuedAt }) => Date.parse(queuedAt)))
      const last = Math.max(...finished.map(({ completedAt }) => Date.parse(completedAt!)))
      const successful = finished.filter(({ status }) => status === 'READY').length
      batches.push({ workers, round, successful, lagAfterUploads, durationSeconds: (last - first) / 1000 })
      write('batches.json', batches)
      console.log(`Round ${round}, workers ${workers}: ${successful}/${batchSize}, drained in ${batches.at(-1)!.durationSeconds}s`)
    }
  }
} finally {
  await client.dispose()
  await scale(1)
}

const summarize = (values: number[]) => {
  const ordered = [...values].sort((a, b) => a - b)
  const pct = (p: number) => Number(ordered[Math.ceil(p * ordered.length) - 1]?.toFixed(2))
  return { p50: pct(.5), p95: pct(.95) }
}
const summary = [1, 2].map((workers) => {
  const groupBatches = batches.filter((batch) => batch.workers === workers)
  const matching = samples.filter((sample) => sample.workers === workers)
  const ready = matching.filter((sample) => sample.status === 'READY')
  return {
    workers, attempts: matching.length, ready: ready.length,
    throughputJobsPerMinute: Number((60 * ready.length / groupBatches.reduce((time, batch) => time + batch.durationSeconds, 0)).toFixed(2)),
    queueMs: summarize(ready.map((job) => Date.parse(job.startedAt!) - Date.parse(job.queuedAt))),
    transcodeMs: summarize(ready.map((job) => Date.parse(job.completedAt!) - Date.parse(job.startedAt!))),
    totalMs: summarize(ready.map((job) => Date.parse(job.completedAt!) - Date.parse(job.queuedAt))),
    uploadAndConfirmMs: summarize(matching.map((job) => job.uploadAndConfirmMs)),
  }
})
write('summary.json', summary)
console.log(directory)
console.log(JSON.stringify(summary, null, 2))
if (samples.some(({ status }) => status !== 'READY')) process.exitCode = 1
