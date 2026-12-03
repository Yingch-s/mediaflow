import { chromium, request } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { baseURL, dataRoot, fixture } from './settings'
import { login, publishFixture, readFeed } from './feed-fixtures'

type Sample = { trial: number; valueMs: number; ok: boolean }
const started = new Date()
const id = started.toISOString().replace(/[-:.]/g, '')
const output = join(dataRoot, 'benchmarks', `watch-vibely-${id}`)
mkdirSync(output, { recursive: true })

function summary(samples: Sample[]) {
  const good = samples.filter((sample) => sample.ok).map((sample) => sample.valueMs).sort((a, b) => a - b)
  const at = (fraction: number) => good.length ? Number(good[Math.ceil(good.length * fraction) - 1].toFixed(1)) : null
  return { attempts: samples.length, successful: good.length, p50: at(.5), p95: at(.95), p99: at(.99) }
}

async function fetchFeed(concurrency: number, total: number) {
  const samples: Sample[] = []
  let issued = 0
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (issued < total) {
      const trial = ++issued
      const begin = performance.now()
      let ok = false
      try {
        const response = await fetch(`${baseURL}/api/v1/feed?limit=20`, { signal: AbortSignal.timeout(10_000) })
        const payload = await response.json()
        ok = response.ok && Array.isArray(payload.items) && payload.items.length === 20
      } catch { /* a failed request is included in the error rate */ }
      samples.push({ trial, valueMs: performance.now() - begin, ok })
    }
  }))
  return samples
}

const api = await request.newContext({ baseURL })
const browser = await chromium.launch({ channel: 'chromium', headless: true })
const feedRuns = new Map<number, Sample[]>()
const playbackRuns = new Map<number, Sample[]>([[8, []], [32, []]])
try {
  const auth = await login(api)
  let published = 0
  let next: string | null = null
  do {
    const page = await readFeed(api, 50, next ?? undefined)
    published += page.items.length
    next = page.nextCursor
  } while (next)
  while (published < 62) {
    await publishFixture(api, auth, `Feed fixture ${id} #${published + 1}`, fixture('preview.mp4'))
    published++
  }
  const older = await publishFixture(api, auth, `Watch baseline 8 MiB ${id}`, fixture('studio-8MiB.mp4'))
  const newer = await publishFixture(api, auth, `Watch baseline 32 MiB ${id}`, fixture('studio-32MiB.mp4'))
  published += 2
  const images = Object.fromEntries(['api', 'web', 'minio', 'mysql'].map((service) => [service,
    execFileSync('docker', ['inspect', '--format', '{{.Image}}', `mediaflow-release-test-${service}-1`], {
      encoding: 'utf8', windowsHide: true,
    }).trim()]))
  writeFileSync(join(output, 'metadata.json'), JSON.stringify({
    application: 'MediaFlow · Vibely frontend', startedAt: started.toISOString(), browser: browser.version(),
    published, images, feedPageSize: 20, feedWarmupPerGroup: 40, viewport: [1366, 900],
    docker: execFileSync('docker', ['info', '--format', '{{.ServerVersion}} / {{.Architecture}} / {{.NCPU}} CPUs / {{.MemTotal}} bytes'],
      { encoding: 'utf8', windowsHide: true }).trim(),
  }, null, 2))

  for (const concurrency of [1, 8]) {
    await fetchFeed(concurrency, 40)
    const samples = await fetchFeed(concurrency, 1000)
    feedRuns.set(concurrency, samples)
    writeFileSync(join(output, `feed-c${concurrency}.json`), JSON.stringify(samples))
    console.log(`Feed concurrency ${concurrency}: ${summary(samples).successful}/1000`)
  }

  const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 900 } })
  async function frame(videoId: string) {
    const handle = await page.waitForFunction((id) => performance.getEntriesByName('mediaflow:watch:first-frame')
      .find((entry) => (entry as PerformanceMeasure).detail === id)?.duration, videoId, { timeout: 12_000 })
    return handle.jsonValue() as Promise<number>
  }
  for (let trial = 1; trial <= 30; trial++) {
    for (const [size, item] of [[32, newer], [8, older]] as const) {
      let sample: Sample
      try {
        await page.goto('/watch')
        if (size === 8) {
          await frame(newer.videoId)
          await page.getByRole('button', { name: '下一条', exact: true }).click()
        }
        sample = { trial, valueMs: await frame(item.videoId), ok: true }
      } catch {
        sample = { trial, valueMs: 0, ok: false }
        console.error(`Playback failed on ${size} MiB trial ${trial}`)
      }
      const samples = playbackRuns.get(size)!
      samples.push(sample)
      writeFileSync(join(output, `frame-${size}MiB.json`), JSON.stringify(samples, null, 2))
    }
    if (trial % 5 === 0) console.log(`Playback rounds: ${trial}/30`)
  }
} finally {
  await browser.close()
  await api.dispose()
}

const result = {
  feed: [...feedRuns].map(([concurrency, samples]) => ({ concurrency, ...summary(samples) })),
  firstFrame: [...playbackRuns].map(([sizeMiB, samples]) => ({ sizeMiB, ...summary(samples) })),
}
writeFileSync(join(output, 'summary.json'), JSON.stringify(result, null, 2))
console.log(output)
console.log(JSON.stringify(result, null, 2))
if ([...result.feed, ...result.firstFrame].some((group) => group.attempts !== group.successful)) process.exitCode = 1
