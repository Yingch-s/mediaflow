import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { FeedVideo, MediaJobStatus } from '../src/api'
import { checked, login, publishFixture } from './feed-fixtures'
import { meter } from './metrics'
import { apiURL, dataRoot, fixture, monitoringURL } from './settings'

const rankingPath = '/api/v1/discovery/trending'
const cacheMeter = 'mediaflow.trending.cache.requests'
const rateMeter = 'mediaflow.rate.limit.requests'
const redis = 'mediaflow-release-test-redis-1'
const project = 'mediaflow-release-test'

function docker(args: string[]) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000, windowsHide: true }).trim()
}

test('cached rankings keep totals live and filter withdrawals during a Redis outage @trending-fault', async ({ request }) => {
  test.setTimeout(55_000)
  const auth = await login(request)
  const viewer = await login(request, 'viewer')
  const video = await publishFixture(request, auth, `Ranking test ${randomUUID()}`, fixture('preview.mp4'))
  const publication = `/api/v1/videos/${video.videoId}/publication`
  const read = async () => checked<FeedVideo[]>(await request.get(rankingPath, { params: { limit: 5 } }))
  const count = async (result: string) => (await meter(request, auth, cacheMeter, `result:${result}`)).COUNT
  try {
    for (let index = 0; index < 8; index++) {
      await checked(await request.post(`/api/v1/feed/${video.videoId}/comments`, {
        headers: { ...viewer, 'Idempotency-Key': randomUUID() }, data: { content: `ranking comment ${index}` },
      }))
    }
    await expect.poll(async () => (await read()).some(item => item.videoId === video.videoId),
      { timeout: 15_000 }).toBe(true)
    const rankReads = await count('rank-db')
    const redisHits = await count('redis-hit')
    await expect.poll(async () => { await read(); return count('redis-hit') }, { timeout: 4_000 }).toBeGreaterThan(redisHits)
    const localHits = await count('local-hit')
    await Promise.all(Array.from({ length: 16 }, read))
    expect(await count('local-hit')).toBeGreaterThan(localHits)
    expect(await count('rank-db')).toBe(rankReads)

    await checked(await request.put(`/api/v1/feed/${video.videoId}/likes`, { headers: viewer }))
    expect((await read()).find(item => item.videoId === video.videoId)?.likeCount).toBe(1)
    const fallbackBefore = await count('redis-fallback')
    docker(['stop', '--time', '2', redis])
    try {
      await expect.poll(async () => {
        expect((await read()).find(item => item.videoId === video.videoId)?.likeCount).toBe(1)
        return count('redis-fallback')
      }, { timeout: 10_000 }).toBeGreaterThan(fallbackBefore)
      await checked(await request.delete(publication, { headers: auth }))
      const current = await read()
      expect(current).toHaveLength(5)
      expect(current.map(item => item.videoId)).not.toContain(video.videoId)
    } finally {
      docker(['start', redis])
    }
    await expect.poll(() => docker(['inspect', '--format', '{{.State.Health.Status}}', redis]), { timeout: 12_000 }).toBe('healthy')
  } finally {
    await checked(await request.delete(publication, { headers: auth }))
  }
})

test('two replicas share an account budget and preserve a per-instance limit during Redis loss @rate-limit', async ({ request }) => {
  test.setTimeout(120_000)
  const replica = `mediaflow-rate-test-${randomUUID().slice(0, 8)}`
  const repository = fileURLToPath(new URL('../../../', import.meta.url))
  const prefix = 'mediaflow:request-budget:v1:'
  function clearTestBudgets() {
    const keys = docker(['exec', redis, 'redis-cli', '--scan', '--pattern', `${prefix}*`]).split(/\r?\n/).filter(Boolean)
    expect(keys.every(key => key.startsWith(prefix))).toBe(true)
    if (keys.length) docker(['exec', redis, 'redis-cli', 'DEL', ...keys])
  }
  clearTestBudgets()
  const auth = await login(request)
  const viewer = await login(request, 'viewer')
  const video = await publishFixture(request, auth, `Limit test ${randomUUID()}`, fixture('preview.mp4'))
  const publication = `/api/v1/videos/${video.videoId}/publication`
  const first = `${apiURL}/api/v1/feed/${video.videoId}/likes`
  let replicaStarted = false
  try {
    clearTestBudgets()
    const logins = await Promise.all(Array.from({ length: 8 }, (_, index) => request.post('/api/v1/auth/login', {
      headers: { 'X-Real-IP': `192.0.2.${index + 1}` }, data: { username: `test-disabled-${index}`, password: 'Synthetic passphrase' },
    })))
    expect(logins.filter(response => response.status() === 401)).toHaveLength(4)
    expect(logins.filter(response => response.status() === 429)).toHaveLength(4)
    expect(logins.find(response => response.status() === 429)?.headers()['retry-after']).toMatch(/^[1-9]\d*$/)

    execFileSync('docker', ['compose', '--file', 'deploy/compose.yml', '--env-file', join(dataRoot, `${project}.env`),
      '--project-name', project, '--profile', 'studio', 'run', '--detach', '--no-deps', '--name', replica,
      '--publish', '127.0.0.1::8080', 'api'], { cwd: repository, timeout: 30_000, windowsHide: true })
    replicaStarted = true
    const host = docker(['port', replica, '8080/tcp'])
    await expect.poll(async () => {
      try { return (await request.get(`http://${host}/actuator/health/readiness`, { timeout: 1000 })).status() }
      catch { return 0 }
    }, { timeout: 35_000 }).toBe(200)
    const second = `http://${host}/api/v1/feed/${video.videoId}/likes`
    const shared = await Promise.all(Array.from({ length: 32 }, (_, index) =>
      request.put(index % 2 === 0 ? first : second, { headers: viewer })))
    expect(shared.filter(response => response.status() === 200)).toHaveLength(8)
    const rejected = shared.filter(response => response.status() === 429)
    expect(rejected).toHaveLength(24)
    expect(await rejected[0].json()).toMatchObject({ code: 'rate_limit_exceeded' })
    expect(rejected.every(response => /^[1-9]\d*$/.test(response.headers()['retry-after']))).toBe(true)
    expect((await request.put(`/api/v1/feed/${video.videoId}/bookmarks`, { headers: viewer })).status()).toBe(429)
    expect((await request.post(`/api/v1/feed/${video.videoId}/comments`, {
      headers: { ...viewer, 'Idempotency-Key': randomUUID() }, data: { content: 'Exceeds the shared budget' },
    })).status()).toBe(429)
    expect((await request.put(first, { headers: auth })).status()).toBe(200)
    await expect.poll(async () => (await request.delete(first, { headers: viewer })).status(), { timeout: 10_000 }).toBe(200)

    docker(['stop', '--time', '2', redis])
    try {
      const local = await Promise.all(Array.from({ length: 16 }, () => request.put(first, { headers: viewer })))
      expect(local.filter(response => response.status() === 200)).toHaveLength(8)
      expect(local.filter(response => response.status() === 429)).toHaveLength(8)
      const fallback = await meter(request, auth, rateMeter, 'store:local')
      expect(fallback.COUNT).toBeGreaterThanOrEqual(16)
    } finally {
      docker(['start', redis])
    }
    await expect.poll(() => docker(['inspect', '--format', '{{.State.Health.Status}}', redis]), { timeout: 12_000 }).toBe('healthy')
    const redisBefore = (await meter(request, auth, rateMeter, 'store:redis')).COUNT
    await expect.poll(async () => {
      if ((await request.delete(first, { headers: viewer })).status() !== 200) return 0
      return (await meter(request, auth, rateMeter, 'store:redis')).COUNT
    }, { timeout: 10_000 }).toBeGreaterThan(redisBefore)
    console.log(JSON.stringify({ login: { allowed: 4, limited: 4 }, replicas: 2, shared: { allowed: 8, limited: 24 },
      withoutRedis: { allowed: 8, limited: 8 } }))
  } finally {
    if (replicaStarted) docker(['rm', '--force', replica])
    clearTestBudgets()
    await checked(await request.delete(publication, { headers: auth }))
  }
})

test('Prometheus collects route latency, cache, outbox and actual job durations @monitoring', async ({ request }) => {
  test.setTimeout(70_000)
  const auth = await login(request)
  async function query(expression: string) {
    const payload = await checked<{ data: { result: Array<{ value: [number, string] }> } }>(
      await request.get(`${monitoringURL}/api/v1/query`, { params: { query: expression } }))
    return payload.data.result.map(item => Number(item.value[1]))
  }
  expect((await request.get(`${apiURL}/actuator/prometheus`, { headers: auth })).status()).toBe(401)
  const webScrape = await request.get('/actuator/prometheus')
  expect(await webScrape.text()).not.toContain('http_server_requests_seconds_bucket')
  await expect.poll(() => query('min(up{job="mediaflow-api"})'), { timeout: 20_000 }).toEqual([1])
  const job = 'sum(mediaflow_media_job_duration_seconds_count{phase="processing",outcome="ready"})'
  const initial = (await query(job))[0]
  const video = await publishFixture(request, auth, `Scraped video ${randomUUID()}`, fixture('preview.mp4'))
  try {
    await expect.poll(async () => (await checked<MediaJobStatus>(await request.get(
      `/api/v1/videos/${video.videoId}/processing`, { headers: auth }))).status, { timeout: 30_000 }).toBe('READY')
    await Promise.all(Array.from({ length: 20 }, () => request.get(rankingPath)))
    await expect.poll(async () => (await query(job))[0], { timeout: 15_000 }).toBeGreaterThan(initial)
    const route = '{uri="/api/v1/discovery/trending",method="GET"}'
    await expect.poll(async () => (await query(`mediaflow:api_requests:rate1m${route}`))[0], { timeout: 15_000 }).toBeGreaterThan(0)
    expect((await query(`mediaflow:api_duration_seconds:p95_1m${route}`))[0]).toBeGreaterThan(0)
    expect((await query(`mediaflow:api_duration_seconds:p99_1m${route}`))[0]).toBeGreaterThan(0)
    expect(await query(`mediaflow:api_server_error_ratio:rate1m${route}`)).toEqual([0])
    expect((await query('sum(mediaflow_trending_cache_requests_total{result="local-hit"})'))[0]).toBeGreaterThan(0)
    expect(await query('max(mediaflow_interactions_outbox_pending)')).toEqual([0])
    expect(await query('max(mediaflow_media_outbox_pending)')).toEqual([0])
  } finally {
    await checked(await request.delete(`/api/v1/videos/${video.videoId}/publication`, { headers: auth }))
  }
})
