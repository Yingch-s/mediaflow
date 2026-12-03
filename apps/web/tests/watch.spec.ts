import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { fixture, minioOrigin, password } from './settings'
import { checked, login, playback, publishFixture, readFeed, register, uploadSource } from './feed-fixtures'

async function signIn(page: Page) {
  await page.goto('/studio/upload')
  await page.getByLabel('账号').fill('creator')
  await page.getByLabel('密码', { exact: true }).fill(password('creator'))
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: '上传视频', exact: true })).toBeVisible()
}

async function waitForFrame(page: Page, videoId: string) {
  await page.waitForFunction((id) => performance.getEntriesByName('mediaflow:watch:first-frame')
    .some((entry) => (entry as PerformanceMeasure).detail === id), videoId)
}

test('author publishes and withdraws, guest plays the pinned source via MinIO Range', async ({ page, browser, request }) => {
  const creator = await login(request)
  const viewer = await login(request, 'viewer')
  const title = `Publication ${randomUUID()}`
  const { videoId } = await register(request, creator, title)
  const publication = `/api/v1/videos/${videoId}/publication`
  const play = `/api/v1/feed/${videoId}/playback`
  expect((await request.put(publication, { headers: creator })).status()).toBe(409)
  expect((await request.put(publication, { headers: viewer })).status()).toBe(404)
  expect((await request.put(publication)).status()).toBe(401)
  expect((await request.get(play)).status()).toBe(404)

  const bytes = readFileSync(fixture('preview.mp4'))
  const { target, headers, version } = await uploadSource(request, creator, videoId, bytes)
  expect((await request.get(play)).status()).toBe(404)
  expect((await readFeed(request, 50)).items.some((item) => item.videoId === videoId)).toBe(false)
  const replay = await request.put(target.uploadUrl, {
    headers: { 'content-type': 'video/mp4', ...headers }, data: Buffer.alloc(bytes.length, 37),
  })
  expect(replay.ok()).toBeTruthy()

  await signIn(page)
  await page.getByRole('link', { name: '我的作品', exact: true }).click()
  const row = page.getByRole('row').filter({ hasText: title })
  await row.getByRole('button', { name: '发布', exact: true }).click()
  await expect(row).toContainText('已发布')
  expect((await request.delete(publication, { headers: viewer })).status()).toBe(404)
  const firstPublication = (await readFeed(request, 1)).items[0]
  expect(firstPublication.videoId).toBe(videoId)
  const replayPublish = await checked<{ publishedAt: string }>(await request.put(publication, { headers: creator }))
  expect(replayPublish.publishedAt).toBe(firstPublication.publishedAt)
  const link = await playback(request, videoId)
  expect(new URL(link.playbackUrl).searchParams.get('versionId')).toBe(version)
  const slice = await request.get(link.playbackUrl, { headers: { Range: 'bytes=0-31' } })
  expect(slice.status()).toBe(206)
  expect(await slice.body()).toEqual(bytes.subarray(0, 32))

  const guest = await browser.newPage({ baseURL: new URL(page.url()).origin })
  try {
    const mediaRequest = guest.waitForRequest((incoming) => incoming.method() === 'GET'
      && new URL(incoming.url()).origin === minioOrigin)
    await guest.goto('/watch')
    await waitForFrame(guest, videoId)
    expect((await mediaRequest).headers()['authorization']).toBeUndefined()
    const player = guest.getByLabel(`播放 ${title}`, { exact: true })
    await player.evaluate((node: HTMLVideoElement) => { node.currentTime = 1 })
    await expect.poll(() => player.evaluate((node: HTMLVideoElement) => node.currentTime)).toBeGreaterThanOrEqual(1)
    await row.getByRole('button', { name: '撤回', exact: true }).click()
    await expect(row).toContainText('已确认上传')
    expect((await request.get(play)).status()).toBe(404)
    expect((await readFeed(request, 50)).items.some((item) => item.videoId === videoId)).toBe(false)
    expect((await request.get(link.playbackUrl, { headers: { Range: 'bytes=0-31' } })).status()).toBe(206)
    await guest.reload()
    await expect(guest.getByRole('heading', { name: title, exact: true })).toHaveCount(0)
  } finally {
    await guest.close()
  }
})

test('feed cursor order and vertical playback move the active video', async ({ page, request }) => {
  const auth = await login(request)
  const older = await publishFixture(request, auth, `Older clip ${randomUUID()}`, fixture('preview.mp4'))
  const newer = await publishFixture(request, auth, `Newer clip ${randomUUID()}`, fixture('preview.mp4'))
  const first = await readFeed(request, 1)
  expect(first.items.map((item) => item.videoId)).toEqual([newer.videoId])
  expect(first.nextCursor).toBeTruthy()
  const second = await readFeed(request, 1, first.nextCursor!)
  expect(second.items.map((item) => item.videoId)).toEqual([older.videoId])
  expect((await request.get('/api/v1/feed?cursor=bad')).status()).toBe(400)

  await page.goto('/watch')
  await waitForFrame(page, newer.videoId)
  await expect(page.getByLabel(`播放 ${newer.title}`, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '下一条', exact: true }).click()
  await waitForFrame(page, older.videoId)
  await expect(page.getByLabel(`播放 ${newer.title}`, { exact: true })).toHaveCount(0)
  await expect(page.locator('video')).toHaveCount(1)
  await expect(page.getByLabel(`播放 ${older.title}`, { exact: true })).toBeVisible()
})

test('an expired playback URL renews against the same confirmed source @playback-ttl', async ({ page, request }) => {
  const auth = await login(request)
  const fixtureVideo = await publishFixture(request, auth, `Renew playback ${randomUUID()}`, fixture('preview.mp4'))
  await page.route((url) => url.pathname.endsWith(`/feed/${fixtureVideo.videoId}/playback`), (route) => {
    const original = new URL(route.request().url())
    original.searchParams.delete('format')
    return route.continue({ url: original.toString() })
  })
  let downloads = 0
  let expiredUrl: string | undefined
  await page.route((url) => url.origin === minioOrigin, async (route) => {
    if (route.request().method() === 'GET' && ++downloads === 1) {
      expiredUrl = route.request().url()
      const duration = Number(new URL(expiredUrl).searchParams.get('X-Amz-Expires'))
      expect(duration).toBeLessThanOrEqual(5)
      await new Promise((resolve) => setTimeout(resolve, 6000))
    }
    await route.continue()
  })
  await page.goto('/watch')
  await waitForFrame(page, fixtureVideo.videoId)
  expect(downloads).toBeGreaterThanOrEqual(2)
  // Chromium can surface MinIO's expired XML response as a blocked media request.
  expect(expiredUrl).toBeTruthy()
  expect((await request.get(expiredUrl!, { headers: { Range: 'bytes=0-31' } })).status()).toBe(403)
})
