import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { CommentPage, CreatedComment } from '../src/api'
import { checked, login, publishFixture, readFeed } from './feed-fixtures'
import { fixture, password } from './settings'

test('published comments page, reject cross-account writes and retain a deleted root while its reply exists', async ({ request }) => {
  const creator = await login(request)
  const viewer = await login(request, 'viewer')
  const video = await publishFixture(request, creator, `Comment API ${randomUUID()}`, fixture('preview.mp4'))
  const other = await publishFixture(request, creator, `Related clip ${randomUUID()}`, fixture('preview.mp4'))
  const path = `/api/v1/feed/${video.videoId}/comments`
  const key = randomUUID()
  const create = async (account: typeof creator, content: string, parentId?: string, clientKey = randomUUID()) =>
    request.post(path, { data: { content, parentId }, headers: { ...account, 'Idempotency-Key': clientKey } })
  expect((await request.post(path, { data: { content: 'guest' } })).status()).toBe(401)
  expect((await create(creator, ' ')).status()).toBe(400)
  const repeated = await Promise.all(Array.from({ length: 6 }, async () =>
    checked<CreatedComment>(await create(creator, '第一条评论', undefined, key))))
  const root = repeated[0].comment
  expect(repeated.every(value => value.comment.id === root.id && value.commentCount === 1)).toBe(true)
  expect((await create(creator, '另一个内容', undefined, key)).status()).toBe(409)
  const second = (await checked<CreatedComment>(await create(viewer, '第二条评论'))).comment
  const reply = (await checked<CreatedComment>(await create(viewer, '保留这个回复', root.id))).comment
  expect((await create(creator, '回复的回复', reply.id)).status()).toBe(404)
  expect((await request.post(`/api/v1/feed/${other.videoId}/comments`, {
    data: { content: 'cross-video', parentId: root.id }, headers: { ...viewer, 'Idempotency-Key': randomUUID() },
  })).status()).toBe(404)
  expect((await request.get(path, { params: { cursor: 'invalid' } })).status()).toBe(400)

  const first = await checked<CommentPage>(await request.get(path, { params: { limit: 1 } }))
  expect(first.items.map(row => row.id)).toEqual([second.id])
  expect(first.items[0].canDelete).toBe(false)
  expect(first.commentCount).toBe(3)
  expect(first.nextCursor).toBeTruthy()
  const next = await checked<CommentPage>(await request.get(path, { params: { limit: 1, cursor: first.nextCursor! }, headers: creator }))
  expect(next.items[0]).toMatchObject({ id: root.id, canDelete: true, replyCount: 1 })

  expect((await request.delete(`${path}/${root.id}`, { headers: viewer })).status()).toBe(404)
  for (let retry = 0; retry < 2; retry++) {
    expect(await checked(await request.delete(`${path}/${root.id}`, { headers: creator }))).toEqual({ commentCount: 2 })
  }
  const roots = await checked<CommentPage>(await request.get(path))
  expect(roots.items[1]).toMatchObject({ id: root.id, deleted: true, content: null, username: null, replyCount: 1 })
  const replies = await checked<CommentPage>(await request.get(path, { params: { parentId: root.id } }))
  expect(replies.items.map(row => row.id)).toEqual([reply.id])
  await checked(await request.delete(`${path}/${reply.id}`, { headers: viewer }))
  expect((await checked<CommentPage>(await request.get(path))).items.map(row => row.id)).toEqual([second.id])
  expect((await readFeed(request, 20)).items.find(row => row.videoId === video.videoId)?.commentCount).toBe(1)
  await checked(await request.delete(`/api/v1/videos/${video.videoId}/publication`, { headers: creator }))
  expect((await request.get(path)).status()).toBe(404)
  expect((await create(viewer, '撤回后无法评论')).status()).toBe(404)
})

test('a visitor can read the Feed panel and after signing in can post, reply and delete', async ({ page, request }) => {
  const creator = await login(request)
  const clip = await publishFixture(request, creator, `Comment UI ${randomUUID()}`, fixture('preview.mp4'))
  const path = `/api/v1/feed/${clip.videoId}/comments`
  const original = '发布者的评论'
  await checked(await request.post(path, { headers: { ...creator, 'Idempotency-Key': randomUUID() }, data: { content: original } }))
  const panel = page.getByTestId('feed-comments-panel')
  const open = async () => {
    await page.getByRole('button', { name: '评论', exact: true }).click()
    await expect(panel.getByText(original, { exact: true })).toBeVisible()
    await expect(page.getByLabel(`播放 ${clip.title}`, { exact: true })).toBeVisible()
  }
  await page.goto('/')
  await open()
  await expect(panel.getByRole('button', { name: '删除评论' })).toHaveCount(0)
  await panel.getByRole('link', { name: '登录后评论' }).click()
  await page.getByLabel('账号', { exact: true }).fill('viewer')
  await page.getByLabel('密码', { exact: true }).fill(password('viewer'))
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(panel.getByText(original, { exact: true })).toBeVisible()
  await expect(page.getByLabel(`播放 ${clip.title}`, { exact: true })).toBeVisible()
  const comment = '从 Feed 发布的评论'
  const reply = '从 Feed 发布的回复'
  await panel.getByRole('textbox', { name: '评论内容' }).fill(comment)
  await panel.getByRole('button', { name: '发送评论' }).click()
  await expect(panel.getByText(comment, { exact: true })).toBeVisible()
  const thread = panel.getByRole('listitem').filter({ hasText: original })
  await thread.getByRole('button', { name: '回复', exact: true }).click()
  await thread.getByRole('textbox', { name: '回复内容' }).fill(reply)
  await thread.getByRole('button', { name: '发送回复' }).click()
  await expect(thread.getByText(reply, { exact: true })).toBeVisible()
  const ownRoot = panel.getByRole('listitem').filter({ hasText: comment })
  await ownRoot.getByRole('button', { name: '删除评论' }).click()
  await panel.getByRole('button', { name: '确认删除' }).click()
  await expect(panel.getByText(comment, { exact: true })).toHaveCount(0)
  await expect(thread.getByText(reply, { exact: true })).toBeVisible()
})

