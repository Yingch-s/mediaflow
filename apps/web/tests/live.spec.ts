import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext } from '@playwright/test'
import type { AccountProfile, Login } from '../src/api'
import { checked } from './feed-fixtures'
import { publishedWork } from './photo-fixtures'

const root = '/api/v1/lives'
const room = (id: string, suffix = '') => root + '/' + id + suffix
type Live = { id: string; status: string; publishing: boolean; recordingEnabled: boolean }
type Replay = { status: string; playbackUrl?: string; videoId?: string; durationSeconds?: number; published: boolean }
type Stats = { status: string; publishing: boolean; viewerCount: number }

test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } })

async function liveAccount(api: APIRequestContext) {
  const username = 'live_' + randomUUID().slice(0, 10)
  const credentials = { username, password: 'Synthetic Live Test 1!' }
  const login = await checked<Login>(await api.post('/api/v1/auth/register', { data: credentials }))
  const auth = { Authorization: 'Bearer ' + login.accessToken }
  const profile = await checked<AccountProfile>(await api.get('/api/v1/me/profile', { headers: auth }))
  return { credentials, auth, id: profile.id }
}

test('live room ownership, audience rules and publication credential lifecycle', async ({ request }) => {
  const [host, viewer] = await Promise.all([liveAccount(request), liveAccount(request)])
  expect(await checked(await request.get(root + '/capabilities'))).toMatchObject({ media: true, recording: true })
  const draft = await checked<Live>(await request.post(root, {
    data: { title: 'Private live ' + randomUUID().slice(0, 8), visibility: 'FOLLOWERS' }, headers: host.auth,
  }))
  const id = draft.id
  try {
    expect(draft.status).toBe('CREATED')
    expect((await request.get(room(id))).status()).toBe(404)
    expect((await request.post(room(id, '/start'), { headers: viewer.auth })).status()).toBe(404)
    expect((await request.post(room(id, '/publish-credential'), { headers: host.auth })).status()).toBe(409)
    const retry = await checked<Live>(await request.post(root, { data: { title: 'Current room retry' }, headers: host.auth }))
    expect(retry.id).toBe(id)
    expect(await checked(await request.post(room(id, '/start'), { headers: host.auth }))).toMatchObject({ status: 'LIVE', publishing: false })
    expect((await request.get(room(id, '/playback'), { headers: viewer.auth })).status()).toBe(404)
    await checked(await request.put('/api/v1/me/following/' + host.id, { headers: viewer.auth }))
    expect(await checked(await request.get(room(id, '/playback'), { headers: viewer.auth }))).toMatchObject({
      type: 'webrtc', whepUrl: null, publishing: false,
    })
    const credential = () => request.post(room(id, '/publish-credential'), { headers: host.auth })
    const first = await checked<{ whipUrl: string }>(await credential())
    const second = await checked<{ whipUrl: string }>(await credential())
    expect(first.whipUrl).toContain('/live-rtc/b-' + id + '/whip?')
    expect(second.whipUrl).not.toBe(first.whipUrl)
    const data = { content: 'Live message', clientId: randomUUID() }
    expect((await request.patch(room(id, '/settings'), { headers: viewer.auth, data: { allowComments: false } })).status()).toBe(404)
    await checked(await request.patch(room(id, '/settings'), { headers: host.auth, data: { allowComments: false } }))
    expect((await request.post(room(id, '/comments'), { headers: viewer.auth, data })).status()).toBe(409)
    await checked(await request.patch(room(id, '/settings'), { headers: host.auth, data: { allowComments: true } }))
    const message = await checked<{ id: number }>(await request.post(room(id, '/comments'), { headers: viewer.auth, data }))
    expect(await checked(await request.post(room(id, '/comments'), { headers: viewer.auth, data }))).toMatchObject({ id: message.id })
    expect((await request.post(room(id, '/comments'), { headers: viewer.auth, data: { ...data, content: 'changed' } })).status()).toBe(409)
    expect((await request.get(room(id, '/comments'))).status()).toBe(404)
    expect(await checked(await request.post(room(id, '/likes'), { headers: viewer.auth, data: { count: 2 } })))
      .toMatchObject({ likeCount: 2 })
    expect((await request.post(room(id, '/end'), { headers: viewer.auth })).status()).toBe(404)
    expect(await checked(await request.post(room(id, '/end'), { headers: host.auth }))).toMatchObject({ status: 'ENDED', publishing: false })
    expect((await credential()).status()).toBe(409)
    expect((await request.get(room(id, '/replay'), { headers: host.auth })).status()).toBe(404)
    expect(await checked(await request.get(room(id, '/analytics'), { headers: host.auth }))).toMatchObject({
      likeCount: 2, commentCount: 1, endReason: 'host',
    })
  } finally {
    await request.post(room(id, '/end'), { headers: host.auth })
  }
})

test('Vibely broadcasts actual browser media, archives it and plays the published replay', async ({ browser, request, baseURL }) => {
  test.setTimeout(110_000)
  const host = await liveAccount(request)
  const studio = await browser.newContext({ baseURL, permissions: ['camera', 'microphone'], viewport: { width: 1440, height: 900 } })
  const audience = await browser.newContext({ baseURL, viewport: { width: 1366, height: 900 } })
  const page = await studio.newPage()
  const viewer = await audience.newPage()
  const title = '直播验收 ' + randomUUID().slice(0, 8)
  let id: string | null = null
  let replayId: string | undefined
  const requests: string[] = []
  for (const active of [page, viewer]) active.on('response', response => {
    const path = new URL(response.url()).pathname
    if (path.startsWith('/api/v1/lives') || path.startsWith('/live-rtc/')) {
      requests.push(response.request().method() + ' ' + path + ' ' + response.status())
    }
  })
  try {
    await page.goto('/live/create')
    await expect(page).toHaveURL(/\/login\?/)
    await page.getByLabel('账号', { exact: true }).fill(host.credentials.username)
    await page.getByLabel('密码', { exact: true }).fill(host.credentials.password)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page).toHaveURL(/\/live\/create$/)
    await page.getByLabel('标题', { exact: true }).fill(title)
    await page.getByText('录制此 LIVE', { exact: true }).click()
    await expect(page.getByRole('switch', { name: /录制此 LIVE/ })).toBeChecked()
    await expect(page.getByRole('button', { name: '上线', exact: true })).toBeEnabled({ timeout: 15_000 })
    const start = performance.now()
    const whip = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/whip') && response.request().method() === 'POST',
      { timeout: 20_000 }).catch(() => null)
    await page.getByRole('button', { name: '上线', exact: true }).click()
    await expect(page).toHaveURL(/\/live\/[0-9a-f-]{36}\/host$/, { timeout: 15_000 })
    id = new URL(page.url()).pathname.split('/')[2]
    expect((await whip)?.status()).toBe(201)
    await expect.poll(async () => (await checked<Stats>(await request.get(room(id!, '/stats')))).publishing, { timeout: 20_000 }).toBe(true)
    const publishReadyMs = performance.now() - start
    const discovery = await checked<{ items: Live[] }>(await request.get(root))
    expect(discovery.items.some(item => item.id === id)).toBe(true)
    const startView = performance.now()
    const whep = viewer.waitForResponse(response => new URL(response.url()).pathname.endsWith('/whep') && response.request().method() === 'POST',
      { timeout: 20_000 }).catch(() => null)
    await viewer.goto('/live/' + id)
    expect((await whep)?.status()).toBe(201)
    await expect.poll(() => viewer.locator('video').evaluateAll(videos =>
      videos.some(video => video instanceof HTMLVideoElement && video.srcObject instanceof MediaStream
        && video.videoWidth > 0 && video.currentTime > 0)),
    { timeout: 20_000 }).toBe(true)
    const firstFrameMs = performance.now() - startView
    await expect.poll(async () => (await checked<Stats>(await request.get(room(id!, '/stats')))).viewerCount, { timeout: 10_000 })
      .toBeGreaterThan(0)
    const startArchive = performance.now()
    await page.getByRole('button', { name: '结束直播', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: '结束直播', exact: true }).click()
    await expect.poll(async () => (await checked<Stats>(await request.get(room(id!, '/stats')))).status).toBe('ENDED')
    expect((await request.get(room(id, '/replay'))).status()).toBe(404)
    await expect.poll(async () => {
      const replay = await checked<Replay>(await request.get(room(id!, '/replay'), { headers: host.auth }))
      replayId = replay.videoId
      return replay.status
    }, { timeout: 55_000, intervals: [500, 1000, 2000] }).toBe('READY')
    const archiveReadyMs = performance.now() - startArchive
    const ownerReplay = await checked<Replay>(await request.get(room(id, '/replay'), { headers: host.auth }))
    expect(ownerReplay.durationSeconds).toBeGreaterThan(0)
    expect(ownerReplay.published).toBe(false)
    expect((await request.get(ownerReplay.playbackUrl!, { headers: { Range: 'bytes=0-63' } })).status()).toBe(206)
    const stats = await checked<{ uniqueViewers: number; peakViewers: number }>(await request.get(room(id, '/analytics'), { headers: host.auth }))
    expect(stats.uniqueViewers).toBeGreaterThan(0)
    expect(stats.peakViewers).toBeGreaterThan(0)
    await page.getByRole('button', { name: '观看回放', exact: true }).click()
    await expect(page).toHaveURL(new RegExp('/replay/' + id + '$'))
    await page.getByRole('button', { name: '在 Studio 中发布', exact: true }).click()
    await expect(page).toHaveURL(/\/vibelystudio\/posts$/)
    const replayWork = page.getByRole('row').filter({ hasText: title })
    await replayWork.getByRole('button', { name: '发布', exact: true }).click({ timeout: 20_000 })
    await expect(replayWork).toContainText('已发布')
    const ready = await checked<Replay>(await request.get(room(id, '/replay')))
    expect(ready).toMatchObject({ videoId: replayId, status: 'READY', published: true })
    const replayStart = performance.now()
    await viewer.goto('/replay/' + id)
    const video = viewer.locator('video')
    await video.evaluate((element: HTMLVideoElement) => { element.muted = true; void element.play().catch(() => {}) })
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.videoWidth > 0 && element.currentTime > 0),
      { timeout: 15_000 }).toBe(true)
    const replayFirstFrameMs = performance.now() - replayStart
    await viewer.goto('/live/' + id)
    await viewer.getByRole('button', { name: '观看回放', exact: true }).click()
    await expect(viewer).toHaveURL(new RegExp('/replay/' + id + '$'))
    console.log(JSON.stringify({ publishReadyMs, firstFrameMs, archiveReadyMs, replayFirstFrameMs }))
  } catch (failure) {
    console.log(JSON.stringify({ requests: requests.slice(-22), hostState: (await page.locator('body').innerText()).slice(0, 1200) }))
    throw failure
  } finally {
    if (!id) id = new URL(page.url()).pathname.match(/^\/live\/([0-9a-f-]{36})\/host$/)?.[1] ?? null
    if (id) await request.post(room(id, '/end'), { headers: host.auth })
    if (replayId) await request.delete(publishedWork(replayId), { headers: host.auth })
    await audience.close()
    await studio.close()
  }
})
