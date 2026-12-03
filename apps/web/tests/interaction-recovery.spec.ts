import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { FeedVideo, InteractionState } from '../src/api'
import { checked, login, publishFixture } from './feed-fixtures'
import { detailMeter, meter } from './metrics'
import { fixture } from './settings'

const broker = 'mediaflow-release-test-kafka-1'
const redis = 'mediaflow-release-test-redis-1'
const changedTopic = 'video.interactions.changed.v1'
const invalidTopic = 'video.interactions.invalid.v1'

function docker(args: string[], input?: string) {
  return execFileSync('docker', args, { encoding: 'utf8', input, timeout: 30_000, windowsHide: true }).trim()
}

function mysql(query: string) {
  return docker(['exec', '-i', 'mediaflow-release-test-mysql-1', 'sh', '-c',
    'export MYSQL_PWD="$MYSQL_PASSWORD"; exec mysql -u "$MYSQL_USER" mediaflow -Ns'], query)
}

function projection(videoId: string) {
  const row = mysql(`SELECT like_count, bookmark_count,
    (SELECT COUNT(*) FROM interaction_outbox WHERE video_id = v.id)
    FROM videos v WHERE v.id = '${videoId}';`)
  return row.split('\t').map(Number)
}

function sendNotice(videoId: string, notice: unknown) {
  docker(['exec', '-i', broker, '/opt/kafka/bin/kafka-console-producer.sh', '--bootstrap-server', 'localhost:9092',
    '--topic', changedTopic, '--property', 'parse.key=true', '--property', 'key.separator=|'],
  `${videoId}|${JSON.stringify(notice)}\n`)
}

function latestOffsets(topic: string) {
  return docker(['exec', broker, '/opt/kafka/bin/kafka-get-offsets.sh', '--bootstrap-server', 'localhost:9092', '--topic', topic])
    .split(/\r?\n/).map(row => Number(row.split(':').at(-1))).reduce((sum, value) => sum + value, 0)
}

function committedOffsets() {
  return docker(['exec', broker, '/opt/kafka/bin/kafka-consumer-groups.sh', '--bootstrap-server',
    'localhost:9092', '--group', 'mediaflow-interactions-v1', '--describe', '--offsets'])
    .split(/\r?\n/).map(row => row.trim().split(/\s+/)).filter(fields => fields[1] === changedTopic)
    .reduce((sum, fields) => sum + (Number(fields[3]) || 0), 0)
}

test('warm video details coalesce misses and preserve counts and withdrawal through a Redis outage @cache-fault', async ({ request }) => {
  test.setTimeout(60_000)
  const auth = await login(request)
  const { videoId, title } = await publishFixture(request, auth, `Cache outage ${randomUUID()} #CacheRecovery`, fixture('preview.mp4'))
  const root = `/api/v1/feed/${videoId}`
  const publication = `/api/v1/videos/${videoId}/publication`
  const detail = async () => checked<FeedVideo>(await request.get(root))
  const reads = async (state: string) => (await meter(request, auth, detailMeter, `result:${state}`)).COUNT
  const keys = () => docker(['exec', redis, 'redis-cli', '--scan', '--pattern', `mediaflow:video-detail:v3:${videoId}:*`])
    .split(/\r?\n/).filter(Boolean)

  try {
    const before = await reads('metadata-db')
    const initial = await Promise.all(Array.from({ length: 32 }, detail))
    expect(initial.every(item => item.title === title && item.tags?.includes('cacherecovery'))).toBe(true)
    expect(await reads('metadata-db')).toBe(before + 1)
    const originalKeys = keys()
    expect(originalKeys).toHaveLength(1)

    const redisHits = await reads('redis-hit')
    await expect.poll(async () => { await detail(); return reads('redis-hit') }, { timeout: 8_000 }).toBeGreaterThan(redisHits)
    expect(await reads('metadata-db')).toBe(before + 1)

    const fallbackBefore = await reads('redis-fallback')
    docker(['stop', '--time', '2', redis])
    try {
      await checked(await request.put(`${root}/likes`, { headers: auth }))
      await expect.poll(async () => {
        expect(await detail()).toMatchObject({ title, likeCount: 1 })
        return reads('redis-fallback')
      }, { timeout: 10_000 }).toBeGreaterThan(fallbackBefore)
      expect(await reads('metadata-db')).toBeGreaterThan(before + 1)
      await checked(await request.delete(publication, { headers: auth }))
      expect((await request.get(root)).status()).toBe(404)
      await checked(await request.put(publication, { headers: auth }))
      expect(await detail()).toMatchObject({ title, likeCount: 1 })
    } finally {
      docker(['start', redis])
    }

    await expect.poll(() => docker(['inspect', '--format', '{{.State.Health.Status}}', redis]), { timeout: 12_000 }).toBe('healthy')
    await expect.poll(async () => { await detail(); return keys().length }, { timeout: 12_000 }).toBe(1)
    expect(keys()[0]).not.toBe(originalKeys[0])
  } finally {
    await checked(await request.delete(publication, { headers: auth }))
  }
})

test('broker recovery folds durable changes once and commits the replay and dead letter @interaction-fault', async ({ request }) => {
  test.setTimeout(120_000)
  const auth = await login(request)
  const viewer = await login(request, 'viewer')
  const { videoId } = await publishFixture(request, auth, `Kafka outage ${randomUUID()}`, fixture('preview.mp4'))
  const root = `/api/v1/feed/${videoId}`
  const publication = `/api/v1/videos/${videoId}/publication`
  const expected = { liked: true, bookmarked: true, likeCount: 1, bookmarkCount: 1 }
  const marker = 'mediaflow.interactions.projection.folds'
  try {
    await expect.poll(() => docker(['inspect', '--format', '{{.State.Health.Status}}', broker])).toBe('healthy')
    let eventId = ''
    let occurredAt = ''
    const foldCount = (await meter(request, auth, marker)).COUNT
    docker(['stop', '--time', '2', broker])
    try {
      await checked(await request.put(`${root}/likes`, { headers: viewer }))
      const responses = await Promise.all(Array.from({ length: 8 }, async () =>
        checked<InteractionState>(await request.put(`${root}/bookmarks`, { headers: viewer }))))
      expect(responses).toEqual(Array.from({ length: 8 }, () => expected))
      expect(await checked<FeedVideo>(await request.get(root))).toMatchObject({ likeCount: 1, bookmarkCount: 1 })
      expect(projection(videoId)).toEqual([0, 0, 2])
      const [id, timestamp] = mysql(`SELECT event_id, DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%fZ')
        FROM interaction_outbox WHERE video_id = '${videoId}' ORDER BY shard LIMIT 1;`).split('\t')
      eventId = id
      occurredAt = timestamp
      expect(eventId).toHaveLength(36)
    } finally {
      docker(['start', broker])
    }
    const restarted = performance.now()
    await expect.poll(() => projection(videoId), { timeout: 55_000, intervals: [250, 1000] }).toEqual([1, 1, 0])
    const recoveryMs = Math.round(performance.now() - restarted)
    expect((await meter(request, auth, marker)).COUNT).toBeGreaterThan(foldCount)
    await expect.poll(() => committedOffsets() - latestOffsets(changedTopic), { timeout: 25_000 }).toBe(0)
    const beforeReplay = committedOffsets()
    const beforeInvalid = latestOffsets(invalidTopic)
    const notice = { eventId, eventType: 'video.interactions.changed', schemaVersion: 1, occurredAt, payload: { videoId } }
    sendNotice(videoId, notice)
    sendNotice(videoId, { ...notice, schemaVersion: 0 })
    await expect.poll(committedOffsets, { timeout: 25_000 }).toBe(beforeReplay + 2)
    expect(latestOffsets(invalidTopic)).toBe(beforeInvalid + 1)
    expect(projection(videoId)).toEqual([1, 1, 0])
    expect(await checked<InteractionState>(await request.get(`${root}/interactions`, { headers: viewer }))).toEqual(expected)
    console.log(JSON.stringify({ scenario: 'kafka-outage', recoveryMs, replayedNotices: 1, deadLetters: 1 }))
  } finally {
    await checked(await request.delete(publication, { headers: auth }))
  }
})

test('scheduled reconciliation restores totals from interaction facts @interaction-reconcile', async ({ request }) => {
  test.setTimeout(60_000)
  const auth = await login(request)
  const { videoId } = await publishFixture(request, auth, `Reconciliation ${randomUUID()}`, fixture('preview.mp4'))
  const publication = `/api/v1/videos/${videoId}/publication`
  const repairs = 'mediaflow.interactions.reconciliation.repairs'
  try {
    await checked(await request.put(`/api/v1/feed/${videoId}/likes`, { headers: auth }))
    await expect.poll(() => projection(videoId), { timeout: 20_000 }).toEqual([1, 0, 0])
    const repairedBefore = (await meter(request, auth, repairs)).COUNT
    mysql(`UPDATE videos SET like_count = 9, bookmark_count = 7 WHERE id = '${videoId}';`)
    await expect.poll(() => projection(videoId), { timeout: 45_000 }).toEqual([1, 0, 0])
    expect((await meter(request, auth, repairs)).COUNT).toBeGreaterThan(repairedBefore)
  } finally {
    await checked(await request.delete(publication, { headers: auth }))
  }
})
