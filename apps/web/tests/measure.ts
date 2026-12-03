import { chromium, type Response } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { baseURL, dataRoot, fixture, minioOrigin, password } from './settings'

type Sample = {
  sizeMiB: number
  attempt: number
  success: boolean
  putMs?: number
  confirmMs?: number
  endToEndMs?: number
  failure?: string
}

async function responseDuration(response: Response) {
  await response.finished()
  const elapsed = response.request().timing().responseEnd
  if (elapsed < 0) throw new Error('response timing unavailable')
  return elapsed
}

function percentiles(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (fraction: number) => sorted.length
    ? Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(1)) : null
  return { p50: at(.5), p95: at(.95) }
}

const time = new Date()
const runId = time.toISOString().replace(/[-:.]/g, '')
const output = join(dataRoot, 'benchmarks', `studio-vibely-${runId}`)
mkdirSync(output, { recursive: true })
const rows: Sample[] = []
const browser = await chromium.launch({ channel: 'chromium', headless: true })
try {
  const images = Object.fromEntries(['api', 'web', 'minio', 'mysql'].map((service) => [service,
    execFileSync('docker', ['inspect', '--format', '{{.Image}}', `mediaflow-release-test-${service}-1`], {
      encoding: 'utf8', windowsHide: true,
    }).trim()]))
  writeFileSync(join(output, 'metadata.json'), JSON.stringify({
    application: 'MediaFlow · Vibely frontend', startedAt: time.toISOString(), origin: baseURL, browser: browser.version(),
    sizesMiB: [8, 32], attemptsPerSize: 30, concurrency: 1, viewport: [1366, 900], images,
    docker: execFileSync('docker', ['info', '--format', '{{.ServerVersion}} / {{.Architecture}} / {{.NCPU}} CPUs / {{.MemTotal}} bytes'],
      { encoding: 'utf8', windowsHide: true }).trim(),
  }, null, 2))
  const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 900 } })
  await page.goto('/studio/upload')
  await page.getByLabel('账号').fill('creator')
  await page.getByLabel('密码', { exact: true }).fill(password('creator'))
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('heading', { name: '上传视频', exact: true }).waitFor()

  for (let attempt = 1; attempt <= 30; attempt++) {
    for (const sizeMiB of [8, 32]) {
      const sample: Sample = { sizeMiB, attempt, success: false }
      try {
        await page.goto('/studio/upload')
        await page.getByLabel('作品标题').fill(`Web measure ${runId} ${sizeMiB} MiB #${attempt}`)
        await page.getByLabel('选择 MP4 文件').setInputFiles(fixture(`studio-${sizeMiB}MiB.mp4`))
        await page.locator('form.upload-card').evaluate((form) => {
          form.addEventListener('submit', () => performance.mark('mediaflow-submit'), { once: true })
        })
        const putResponse = page.waitForResponse((response) => response.request().method() === 'PUT'
          && new URL(response.url()).origin === minioOrigin, { timeout: 20_000 })
        const confirmation = page.waitForResponse((response) => response.request().method() === 'POST'
          && /^\/api\/v1\/uploads\/[^/]+\/complete$/.test(new URL(response.url()).pathname), { timeout: 20_000 })
        const [put, confirm] = await Promise.all([
          putResponse, confirmation, page.getByRole('button', { name: '开始上传' }).click(),
        ])
        if (!put.ok() || !confirm.ok()) throw new Error(`PUT ${put.status()}, confirmation ${confirm.status()}`)
        await page.getByText('已确认上传', { exact: true }).waitFor({ timeout: 10_000 })
        const total = await page.evaluate(() => performance.now() - performance.getEntriesByName('mediaflow-submit')[0].startTime)
        sample.endToEndMs = Number(total.toFixed(2))
        sample.putMs = await responseDuration(put)
        sample.confirmMs = await responseDuration(confirm)
        sample.success = true
      } catch (failure) {
        sample.failure = failure instanceof Error ? failure.name : 'measurement_error'
        console.error(`Failed capture for ${sizeMiB} MiB #${attempt} (${sample.failure})`)
      }
      rows.push(sample)
      writeFileSync(join(output, 'samples.json'), JSON.stringify(rows, null, 2))
    }
    if (attempt % 5 === 0) console.log(`${rows.filter((row) => row.success).length}/${rows.length} completed; ${output}`)
  }
} finally {
  await browser.close()
}

const summary = [8, 32].map((sizeMiB) => {
  const group = rows.filter((row) => row.sizeMiB === sizeMiB)
  const successful = group.filter((row) => row.success)
  return {
    sizeMiB, attempts: group.length, successful: successful.length,
    directPutMs: percentiles(successful.map((row) => row.putMs!)),
    confirmationMs: percentiles(successful.map((row) => row.confirmMs!)),
    endToEndMs: percentiles(successful.map((row) => row.endToEndMs!)),
  }
})
writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2))
console.log(JSON.stringify(summary, null, 2))
if (rows.some((row) => !row.success)) process.exitCode = 1
