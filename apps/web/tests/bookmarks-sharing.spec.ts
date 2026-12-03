import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { BookmarkPage, FeedPage, FeedVideo } from '../src/api'
import { checked, login, publishFixture, readFeed } from './feed-fixtures'
import { fixture, password } from './settings'

test('bookmarks are private and preserve cursor order across withdrawal and republication', async ({ request }) => {
  const creator = await login(request)
  const viewer = await login(request, 'viewer')
  const old = await publishFixture(request, creator, `Bookmark older ${randomUUID()}`, fixture('preview.mp4'))
  const fresh = await publishFixture(request, creator, `Bookmark newer ${randomUUID()}`, fixture('preview.mp4'))
  const route = '/api/v1/me/bookmarks'
  const save = (id: string) => request.put(`/api/v1/feed/${id}/bookmarks`, { headers: viewer })
  expect((await request.get(route)).status()).toBe(401)
  await checked(await save(old.videoId))
  await checked(await save(fresh.videoId))
  const first = await checked<BookmarkPage>(await request.get(route, { params: { limit: 1 }, headers: viewer }))
  expect(first.items.map(entry => entry.video.videoId)).toEqual([fresh.videoId])
  expect(first.nextCursor).toBeTruthy()
  expect((await checked<BookmarkPage>(await request.get(route, {
    params: { limit: 1, cursor: first.nextCursor! }, headers: viewer,
  }))).items.map(entry => entry.video.videoId)).toEqual([old.videoId])
  const creatorSaves = await checked<BookmarkPage>(await request.get(route, { headers: creator }))
  expect(creatorSaves.items.some(entry => [old.videoId, fresh.videoId].includes(entry.video.videoId))).toBe(false)
  await checked(await save(fresh.videoId))
  const repeated = await checked<BookmarkPage>(await request.get(route, { params: { limit: 1 }, headers: viewer }))
  expect(repeated.items[0].savedAt).toBe(first.items[0].savedAt)
  const publication = `/api/v1/videos/${fresh.videoId}/publication`
  await checked(await request.delete(publication, { headers: creator }))
  expect((await checked<BookmarkPage>(await request.get(route, { params: { limit: 1 }, headers: viewer })))
    .items[0].video.videoId).toBe(old.videoId)
  await checked(await request.put(publication, { headers: creator }))
  expect((await checked<BookmarkPage>(await request.get(route, { params: { limit: 1 }, headers: viewer })))
    .items[0].savedAt).toBe(first.items[0].savedAt)
  await checked(await request.delete(`/api/v1/feed/${fresh.videoId}/bookmarks`, { headers: viewer }))
  expect((await checked<BookmarkPage>(await request.get(route, { params: { limit: 1 }, headers: viewer })))
    .items[0].video.videoId).toBe(old.videoId)
})

test('public sharing opens the selected Feed clip and an authenticated bookmark opens the same route', async ({ page, browser, request, baseURL }) => {
  const creator = await login(request)
  const viewer = await login(request, 'viewer')
  const older = await publishFixture(request, creator, `Share next ${randomUUID()}`, fixture('preview.mp4'))
  const selected = await publishFixture(request, creator, `Share target ${randomUUID()}`, fixture('preview.mp4'))
  for (let index = 0; index < 12; index++) {
    await publishFixture(request, creator, `Newer than shared clip ${index + 1} ${randomUUID()}`, fixture('preview.mp4'))
  }
  expect((await readFeed(request, 10)).items.some(item => item.videoId === selected.videoId)).toBe(false)
  const metadata = await checked<FeedVideo>(await request.get(`/api/v1/feed/${selected.videoId}`))
  expect(metadata.title).toBe(selected.title)
  const anchor = await checked<FeedPage>(await request.get('/api/v1/feed', { params: { limit: 1, startAt: selected.videoId } }))
  expect(anchor.items[0].videoId).toBe(selected.videoId)
  expect((await readFeed(request, 1, anchor.nextCursor!)).items[0].videoId).toBe(older.videoId)
  expect((await request.get('/api/v1/feed', { params: { cursor: anchor.nextCursor!, startAt: selected.videoId } })).status()).toBe(400)

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto(`/watch/${selected.videoId}`)
  await expect(page.getByLabel(`播放 ${selected.title}`, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '分享', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '分享视频' })
  await expect(dialog.getByLabel('分享链接')).toHaveValue(`${baseURL}/watch/${selected.videoId}`)
  await dialog.getByRole('button', { name: '复制链接' }).click()
  await expect(dialog.getByRole('status')).toHaveText('已复制分享链接')
  const url = await page.evaluate(() => navigator.clipboard.readText())
  const guest = await browser.newContext()
  try {
    const reader = await guest.newPage()
    await reader.goto(url)
    await expect(reader.getByLabel(`播放 ${selected.title}`, { exact: true })).toBeVisible()
    await reader.getByRole('button', { name: '下一条', exact: true }).click()
    await expect(reader.getByLabel(`播放 ${older.title}`, { exact: true })).toBeVisible()
    await checked(await request.put(`/api/v1/feed/${selected.videoId}/bookmarks`, { headers: viewer }))
    await page.goto('/favorites')
    await page.getByLabel('账号', { exact: true }).fill('viewer')
    await page.getByLabel('密码', { exact: true }).fill(password('viewer'))
    await page.getByRole('button', { name: '登录', exact: true }).click()
    const favorites = page.getByRole('main')
    await expect(favorites.getByRole('heading', { name: '我的收藏' })).toBeVisible()
    await favorites.getByRole('link', { name: new RegExp(selected.title) }).click()
    await expect(page.getByLabel(`播放 ${selected.title}`, { exact: true })).toBeVisible()
    await page.getByRole('link', { name: '我的收藏' }).click()
    await page.getByRole('button', { name: `取消收藏 ${selected.title}` }).click()
    await expect(favorites.getByText(selected.title, { exact: true })).toHaveCount(0)

    await checked(await request.delete(`/api/v1/videos/${selected.videoId}/publication`, { headers: creator }))
    expect((await request.get(`/api/v1/feed/${selected.videoId}`)).status()).toBe(404)
    await reader.goto(url)
    await expect(reader.getByText('这条视频已撤回或不可用。', { exact: true })).toBeVisible()
    await expect(reader.locator('video[aria-label^="播放 "]')).toHaveCount(0)
    await reader.goto(`${baseURL}/watch/invalid`)
    await expect(reader.getByText('这条视频已撤回或不可用。', { exact: true })).toBeVisible()
  } finally {
    await guest.close()
  }
})

