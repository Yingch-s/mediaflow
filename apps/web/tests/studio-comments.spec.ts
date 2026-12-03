import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext } from '@playwright/test'
import type { AccountProfile, CommentPage, CreatedComment } from '../src/api'
import { checked, publishFixture } from './feed-fixtures'
import { fixture } from './settings'

const base = '/api/v1'
const studio = base + '/studio/comments'
const feed = (id: string) => `${base}/feed/${id}/comments`
const publication = (id: string) => `${base}/videos/${id}/publication`
type Item = { id: string; content: string | null; videoPublicId: string; username: string | null;
  parentUsername: string | null; repliedByCreator: boolean; heartedByCreator: boolean; deleted: boolean; canReply: boolean }
type List = { items: Item[]; nextCursor: string | null; work: { id: string; published: boolean } | null }

async function account(api: APIRequestContext) {
  const username = `discussion_${randomUUID().slice(0, 10)}`
  const password = 'Studio discussion test 1!'
  const session = await checked<{ accessToken: string }>(await api.post(base + '/auth/register', {
    data: { username, password, displayName: username },
  }))
  const headers = { Authorization: 'Bearer ' + session.accessToken }
  const profile = await checked<AccountProfile>(await api.get(base + '/me/profile', { headers }))
  return { username, password, headers, id: profile.id }
}

function send(api: APIRequestContext, path: string, headers: Record<string, string>, content: string, parentId?: string, key = randomUUID()) {
  return api.post(path, { headers: { ...headers, 'Idempotency-Key': key }, data: { content, parentId } })
}

test('Studio scopes search, lists, replies, hearts and deletions to the creator’s works', async ({ request }) => {
  const [creator, member, other] = await Promise.all([account(request), account(request), account(request)])
  const first = await publishFixture(request, creator.headers, '第一条作品', fixture('preview.mp4'))
  const second = await publishFixture(request, creator.headers, '第二条作品', fixture('preview.mp4'))
  const outside = await publishFixture(request, other.headers, '其他创作者作品', fixture('preview.mp4'))
  const list = (params: Record<string, string> = {}) =>
    request.get(studio, { headers: creator.headers, params }).then(checked<List>)
  try {
    await checked(await request.put(`${base}/me/following/${creator.id}`, { headers: member.headers }))
    const topic = (await checked<CreatedComment>(await send(request, feed(first.videoId), member.headers, '第一个投票%_'))).comment
    const another = (await checked<CreatedComment>(await send(request, feed(second.videoId), other.headers, '第二个投票XY'))).comment
    await checked(await send(request, feed(outside.videoId), member.headers, '需要隔离的内容'))
    const workPath = `${studio}/${first.videoId}`
    const remove = workPath + '/' + topic.id
    const heart = remove + '/heart'
    expect((await request.get(studio)).status()).toBe(401)
    expect((await request.get(studio, { headers: other.headers, params: { videoId: first.videoId } })).status()).toBe(404)
    expect((await send(request, workPath, other.headers, '无权回复', topic.id)).status()).toBe(404)
    expect((await request.delete(remove, { headers: other.headers })).status()).toBe(404)
    expect((await request.put(heart, { headers: other.headers })).status()).toBe(404)
    expect((await request.delete(feed(first.videoId) + '/' + topic.id, { headers: creator.headers })).status()).toBe(404)
    expect((await list({ query: '%_' })).items.map(item => item.id)).toEqual([topic.id])
    expect((await list({ query: '第一个投票%_' })).items.map(item => item.id)).toEqual([topic.id])
    expect((await list({ query: '第一条作品' })).items.map(item => item.id)).toEqual([topic.id])
    expect((await list({ query: '@' + member.username, postedBy: 'followers', followerBands: 'lt5k' })).items.map(item => item.id)).toEqual([topic.id])
    expect((await list({ postedBy: 'non_followers', from: '2020-01-01T00:00:00Z', until: '2030-01-01T00:00:00Z' }))
      .items.map(item => item.id)).toEqual([another.id])
    expect((await list({ until: '2020-01-01T00:00:00Z' })).items).toEqual([])
    const page = await list({ sort: 'oldest', limit: '1' })
    expect(page.items.map(item => item.id)).toEqual([topic.id])
    expect((await list({ sort: 'oldest', limit: '1', cursor: page.nextCursor! })).items.map(item => item.id)).toEqual([another.id])
    expect((await list({ replyStatus: 'unreplied' })).items.map(item => item.id)).toEqual([another.id, topic.id])

    const key = randomUUID()
    const reply = () => send(request, workPath, creator.headers, '谢谢你的评论', topic.id, key).then(checked<CreatedComment>)
    const firstReply = await reply()
    expect(await reply()).toEqual(firstReply)
    expect(firstReply.commentCount).toBe(2)
    expect((await list({ replyStatus: 'replied' })).items).toMatchObject([{ id: topic.id, repliedByCreator: true }])
    expect((await list({ replyStatus: 'unreplied' })).items.map(item => item.id)).toEqual([another.id])
    expect((await send(request, workPath, creator.headers, '不允许多层回复', firstReply.comment.id)).status()).toBe(404)
    expect((await send(request, workPath, creator.headers, '跨作品引用不允许', another.id)).status()).toBe(404)
    expect(await checked(await request.put(heart, { headers: creator.headers }))).toEqual({ heartedByCreator: true })
    expect(await checked(await request.put(heart, { headers: creator.headers }))).toEqual({ heartedByCreator: true })
    expect((await checked<CommentPage>(await request.get(feed(first.videoId)))).items[0].heartedByCreator).toBe(true)
    expect(await checked(await request.delete(heart, { headers: creator.headers }))).toEqual({ heartedByCreator: false })
    expect(await checked(await request.put(heart, { headers: creator.headers }))).toEqual({ heartedByCreator: true })
    expect(await checked(await request.delete(remove, { headers: creator.headers }))).toEqual({ commentCount: 1 })
    expect(await checked(await request.delete(remove, { headers: creator.headers }))).toEqual({ commentCount: 1 })
    expect((await request.put(heart, { headers: creator.headers })).status()).toBe(404)
    const thread = await list({ videoId: first.videoId, thread: topic.id, sort: 'oldest' })
    expect(thread.items).toMatchObject([
      { id: topic.id, content: null, username: null, deleted: true, heartedByCreator: false },
      { id: firstReply.comment.id, deleted: false, parentUsername: null },
    ])
    const feedThread = await checked<CommentPage>(await request.get(feed(first.videoId), { params: { parentId: topic.id } }))
    expect(feedThread.items[0].content).toBe('谢谢你的评论')
    await checked(await request.delete(publication(second.videoId), { headers: creator.headers }))
    expect((await list({ videoId: second.videoId }))).toMatchObject({ work: { published: false }, items: [{ id: another.id, canReply: false }] })
    expect((await send(request, `${studio}/${second.videoId}`, creator.headers, '撤回后暂停回复', another.id)).status()).toBe(404)
    expect(await checked(await request.delete(`${studio}/${second.videoId}/${another.id}`, { headers: creator.headers }))).toEqual({ commentCount: 0 })
  } finally {
    await checked(await request.delete(publication(first.videoId), { headers: creator.headers }))
    await checked(await request.delete(publication(second.videoId), { headers: creator.headers }))
    await checked(await request.delete(publication(outside.videoId), { headers: other.headers }))
  }
})

test('Vibely Studio keeps the comment entry, discussion, reply, heart and removal on mobile', async ({ page, request }) => {
  const [creator, viewer] = await Promise.all([account(request), account(request)])
  const clip = await publishFixture(request, creator.headers, '手机评论验收作品', fixture('preview.mp4'))
  await checked(await send(request, feed(clip.videoId), viewer.headers, '手机浏览原评论'))
  const path = '/vibelystudio/comment/' + clip.videoId
  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(path)
    await expect(page).toHaveURL(/\/login\?/)
    await page.getByLabel('账号', { exact: true }).fill(creator.username)
    await page.getByLabel('密码', { exact: true }).fill(creator.password)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(path + '$'))
    await expect(page.getByRole('heading', { name: '作品评论' })).toBeVisible()
    const original = page.getByRole('article').filter({ hasText: '手机浏览原评论' })
    const heart = original.getByRole('button', { name: '创作者点赞' })
    await heart.click()
    await expect(heart).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('link', { name: '在 Feed 中查看' }).click()
    await expect(page.getByText('创作者赞过', { exact: true })).toBeVisible()
    await page.goto(path)
    await original.getByRole('button', { name: '回复', exact: true }).click()
    await page.getByLabel('回复内容', { exact: true }).fill('手机发送的创作者回复')
    await page.getByRole('button', { name: '发送回复' }).click()
    await expect(page.getByText('已发送回复')).toBeVisible()
    await original.getByRole('link', { name: /查看讨论/ }).click()
    await expect(page.getByRole('heading', { name: '评论讨论' })).toBeVisible()
    await expect(page.getByText('手机发送的创作者回复', { exact: true })).toBeVisible()
    await original.getByRole('button', { name: '删除', exact: true }).click()
    await page.getByRole('dialog', { name: '删除这条评论？' }).getByRole('button', { name: '确认删除' }).click()
    await expect(page.getByText('评论已删除', { exact: true })).toBeVisible()
    await expect(page.getByText('此评论已删除', { exact: true })).toBeVisible()
    await expect(page.getByText('手机发送的创作者回复', { exact: true })).toBeVisible()
    await page.getByRole('link', { name: '全部评论', exact: true }).click()
    await page.getByRole('searchbox', { name: '搜索评论' }).fill('手机发送的创作者回复')
    await expect(page.getByText('手机发送的创作者回复', { exact: true })).toBeVisible()
    await expect(page.getByText('此评论已删除', { exact: true })).toHaveCount(0)
    await page.goto('/vibelystudio/posts')
    const row = page.getByRole('row').filter({ hasText: '手机评论验收作品' })
    await expect(row.getByRole('link', { name: '评论', exact: true })).toHaveAttribute('href', path)
  } finally {
    await checked(await request.delete(publication(clip.videoId), { headers: creator.headers }))
  }
})
