import { chromium, type Request, type Response } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checked, login } from './feed-fixtures'
import { interruptAfterParts, isPartPut, partNumber, payloadSizes } from './multipart-browser'
import { baseURL, dataRoot, fixture, password } from './settings'

type Mode = 'restart' | 'resume'
type Sample = {
  attempt: number
  mode: Mode
  success: boolean
  storedBeforeFailure?: number[]
  bytesBeforeFailure?: number
  receivedOnRetry?: number[]
  retryParts?: number[]
  retryBytes?: number
  retryMs?: number
  failure?: string
}

const MiB = 1024 * 1024
const sizeMiB = 48
const keptParts = 3
const attempts = 12
const startedAt = new Date()
const runId = startedAt.toISOString().replace(/[-:.]/g, '')
const directory = join(dataRoot, 'benchmarks', `multipart-${runId}`)
const source = fixture(`studio-${sizeMiB}MiB.mp4`)
const order: Mode[] = ['restart', 'resume']
const rows: Sample[] = []
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', windowsHide: true }).trim()
const sortParts = (requests: Request[]) => requests.map(partNumber).sort((a, b) => a - b)
const sum = (items: number[]) => items.reduce((total, value) => total + value, 0)
const persist = (name: string, value: unknown) => writeFileSync(join(directory, name), JSON.stringify(value, null, 2))
const measurementError = (reason: string) => new Error(`Measurement: ${reason}`)

mkdirSync(directory, { recursive: true })
const browser = await chromium.launch({ channel: 'chromium', headless: true })
try {
  const images = Object.fromEntries(['api', 'web', 'minio', 'mysql'].map((service) => [
    service, docker('inspect', '--format', '{{.Image}}', `mediaflow-release-test-${service}-1`),
  ]))
  persist('metadata.json', {
    startedAt: startedAt.toISOString(), browser: browser.version(), origin: baseURL, sizeMiB, keptParts,
    attemptsPerMode: attempts, browserConcurrency: 1, maximumConcurrentParts: 3, partSizeMiB: 8,
    docker: docker('info', '--format', '{{.ServerVersion}} / {{.Architecture}} / {{.NCPU}} CPUs / {{.MemTotal}} bytes'),
    images,
  })
  const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 900 } })
  page.setDefaultTimeout(20_000)
  await page.goto('/studio/upload')
  await page.getByLabel('账号').fill('creator')
  await page.getByLabel('密码', { exact: true }).fill(password('creator'))
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('heading', { name: '上传视频', exact: true }).waitFor()
  const auth = await login(page.request)

  for (let attempt = 0; attempt <= attempts; attempt++) {
    const modes = attempt % 2 === 0 ? order : [...order].reverse()
    for (const mode of modes) {
      const sample: Sample = { attempt, mode, success: false }
      const confirmedParts: Request[] = []
      const record = (response: Response) => {
        if (response.ok() && isPartPut(response.request())) confirmedParts.push(response.request())
      }
      try {
        await page.goto('/studio/upload')
        await page.getByLabel('作品标题').fill(`Multipart measure ${runId} ${mode} #${attempt}`)
        await page.getByLabel('选择 MP4 文件').setInputFiles(source)
        const endInterruption = await interruptAfterParts(page, keptParts)
        try {
          await page.getByRole('button', { name: '开始上传' }).click()
          await page.getByRole('alert').filter({ hasText: '文件传输中断' }).waitFor()
        } finally {
          const stored = await endInterruption()
          sample.storedBeforeFailure = sortParts(stored)
        }
        if (sample.storedBeforeFailure.join() !== '1,2,3') throw measurementError('unexpected first transfer')
        const videoId = new URL(page.url()).searchParams.get('video')
        if (!videoId) throw measurementError('draft ID missing')
        const multipart = `/api/v1/videos/${videoId}/multipart-upload`
        const active = await checked<{ uploadId: string; partSizeBytes: number; receivedParts: number[] }>(
          await page.request.get(multipart, { headers: auth }))
        if (active.partSizeBytes !== 8 * MiB || active.receivedParts.join() !== '1,2,3') {
          throw measurementError('MinIO did not confirm the first three parts')
        }
        sample.bytesBeforeFailure = active.partSizeBytes * active.receivedParts.length
        if (mode === 'restart') {
          const discard = await page.request.delete(`${multipart}/${active.uploadId}`, { headers: auth })
          if (discard.status() !== 204) throw measurementError('discard failed')
        }
        await page.reload()
        await page.getByRole('heading', { name: '继续上传' }).waitFor()
        await page.locator('input[name="title"]:enabled').waitFor()
        await page.getByLabel('选择 MP4 文件').setInputFiles(source)
        page.on('response', record)
        const started = performance.now()
        const [response] = await Promise.all([
          page.waitForResponse((result) => result.request().method() === 'PUT' && result.url().endsWith(multipart)),
          page.getByRole('button', { name: '开始上传' }).click(),
        ])
        if (!response.ok()) throw measurementError(`opening the retry returned HTTP ${response.status()}`)
        const state = await response.json()
        sample.receivedOnRetry = state.receivedParts
        if (state.receivedParts.join() !== (mode === 'restart' ? '' : '1,2,3')) {
          throw measurementError('retry opened with unexpected verified parts')
        }
        await page.getByRole('status').filter({ hasText: '已确认上传' }).waitFor()
        sample.retryMs = Number((performance.now() - started).toFixed(2))
        sample.retryParts = sortParts(confirmedParts)
        sample.retryBytes = sum(await payloadSizes(confirmedParts))
        const expectedParts = mode === 'restart' ? [1, 2, 3, 4, 5, 6] : [4, 5, 6]
        sample.success = sample.retryParts.join() === expectedParts.join()
          && sample.retryBytes === expectedParts.length * 8 * MiB
      } catch (failure) {
        sample.failure = failure instanceof Error
          ? (failure.message.startsWith('Measurement:') ? failure.message : failure.name)
          : 'measurement_error'
      } finally {
        page.off('response', record)
      }
      if (attempt === 0 && !sample.success) {
        persist('warmup-failure.json', sample)
        throw new Error(`Multipart warmup failed for ${mode} (${sample.failure ?? 'payload mismatch'})`)
      }
      if (attempt > 0) {
        rows.push(sample)
        persist('samples.json', rows)
      }
    }
    if (attempt > 0 && attempt % 4 === 0) console.log(`${rows.filter((row) => row.success).length}/${rows.length} successful`)
  }
} finally {
  await browser.close()
}

const summary = order.map((mode) => {
  const samples = rows.filter((sample) => sample.mode === mode)
  const valid = samples.filter((sample) => sample.success)
  const timings = valid.map((sample) => sample.retryMs!).sort((a, b) => a - b)
  const percentile = (fraction: number) => timings[Math.ceil(timings.length * fraction) - 1] ?? null
  return {
    mode, samples: samples.length, successful: valid.length,
    retryBytes: [...new Set(valid.map((sample) => sample.retryBytes))],
    totalBytes: [...new Set(valid.map((sample) => sample.bytesBeforeFailure! + sample.retryBytes!))],
    retryP50Ms: percentile(.50), retryP95Ms: percentile(.95),
  }
})
persist('summary.json', summary)
console.log(directory)
console.log(JSON.stringify(summary, null, 2))
if (rows.some((sample) => !sample.success)) process.exitCode = 1
