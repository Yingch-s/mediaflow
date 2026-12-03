import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { InteractionState } from '../src/api'
import { checked, login, publishFixture, readFeed, register } from './feed-fixtures'
import { fixture, password } from './settings'

test('liked and bookmarked membership, totals and visibility stay consistent across retries', async ({ request }) => {
  const creator = await login(request)
  const viewer = await login(request, 'viewer')
  const { videoId } = await publishFixture(request, creator, `Interaction consistency ${randomUUID()}`, fixture('preview.mp4'))
  const root = `/api/v1/feed/${videoId}`
  const read = async (headers: Record<string, string>) => checked<InteractionState>(await request.get(`${root}/interactions`, { headers }))
  expect((await request.put(`${root}/likes`)).status()).toBe(401)
  expect((await request.get(`${root}/interactions`)).status()).toBe(401)
  const duplicates = await Promise.all(Array.from({ length: 16 }, async () =>
    checked<InteractionState>(await request.put(`${root}/likes`, { headers: creator }))))
  expect(duplicates.every(state => state.liked && state.likeCount === 1)).toBe(true)
  await Promise.all([
    checked(await request.put(`${root}/likes`, { headers: viewer })),
    checked(await request.put(`${root}/bookmarks`, { headers: creator })),
    checked(await request.put(`${root}/bookmarks`, { headers: viewer })),
  ])
  await Promise.all(Array.from({ length: 8 }, async () =>
    checked(await request.delete(`${root}/likes`, { headers: creator }))))
  expect(await read(creator)).toEqual({ liked: false, bookmarked: true, likeCount: 1, bookmarkCount: 2 })
  expect(await read(viewer)).toEqual({ liked: true, bookmarked: true, likeCount: 1, bookmarkCount: 2 })
  const publicClip = (await readFeed(request, 20)).items.find(item => item.videoId === videoId)
  expect(publicClip).toMatchObject({ likeCount: 1, bookmarkCount: 2 })
  expect(publicClip).not.toHaveProperty('liked')
  expect(publicClip).not.toHaveProperty('bookmarked')

  const pending = await register(request, creator, `Private interaction ${randomUUID()}`)
  expect((await request.put(`/api/v1/feed/${pending.videoId}/bookmarks`, { headers: viewer })).status()).toBe(404)
  const publication = `/api/v1/videos/${videoId}/publication`
  await checked(await request.delete(publication, { headers: creator }))
  expect((await request.delete(`${root}/bookmarks`, { headers: viewer })).status()).toBe(404)
  expect((await request.get(`${root}/interactions`, { headers: creator })).status()).toBe(404)
  await checked(await request.put(publication, { headers: creator }))
  expect(await read(viewer)).toEqual({ liked: true, bookmarked: true, likeCount: 1, bookmarkCount: 2 })
})

test('Feed prompts guests to sign in and persists their actions while changing clips', async ({ page, request }) => {
  const creator = await login(request)
  const second = await publishFixture(request, creator, `Another clip ${randomUUID()}`, fixture('preview.mp4'))
  const first = await publishFixture(request, creator, `Feed reactions ${randomUUID()}`, fixture('preview.mp4'))
  const rail = page.getByRole('group', { name: '视频互动' })
  const button = (name: string) => rail.getByRole('button', { name, exact: true })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: first.title, exact: true })).toBeVisible()
  await button('赞').click()
  await page.getByLabel('账号', { exact: true }).fill('viewer')
  await page.getByLabel('密码', { exact: true }).fill(password('viewer'))
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: first.title, exact: true })).toBeVisible()

  await button('赞').click()
  await expect(button('取消赞')).toHaveAttribute('aria-pressed', 'true')
  await button('收藏').click()
  await expect(button('取消收藏')).toHaveAttribute('aria-pressed', 'true')

  const failedWrite = '**/api/v1/feed/*/likes'
  await page.route(failedWrite, route => route.fulfill({ status: 503, json: { code: 'unavailable' } }))
  await button('取消赞').click()
  await expect(page.getByText('暂时无法确认互动状态。', { exact: true })).toBeVisible()
  await expect(button('取消赞')).toBeDisabled()
  await expect(button('取消赞')).toHaveAttribute('aria-pressed', 'true')
  await page.unroute(failedWrite)
  await page.getByRole('button', { name: '重试读取' }).click()
  await expect(button('取消赞')).toHaveAttribute('aria-pressed', 'true')

  await page.getByRole('button', { name: '下一条', exact: true }).click()
  await expect(page.getByRole('heading', { name: second.title, exact: true })).toBeVisible()
  await expect(button('赞')).toHaveAttribute('aria-pressed', 'false')
  await expect(button('收藏')).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: '上一条', exact: true }).click()
  await expect(button('取消赞')).toHaveAttribute('aria-pressed', 'true')
  await expect(button('取消收藏')).toHaveAttribute('aria-pressed', 'true')
  await button('取消赞').click()
  await button('取消收藏').click()
  await page.reload()
  await expect(button('赞')).toBeEnabled()
  await expect(button('收藏')).toHaveAttribute('aria-pressed', 'false')
  await expect(button('赞')).toHaveAttribute('aria-pressed', 'false')
})
