import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { FeedPage, FeedVideo } from '../src/api'
import { checked, login, publishFixture, register } from './feed-fixtures'
import { fixture, password } from './settings'

type Author = { id: string; username: string; followerCount: number; followingCount: number; followedByViewer: boolean }
type TopicPage = FeedPage & { tag: string; videoCount: number }
type Search = { authors: Author[]; topics: { tag: string; videoCount: number }[]; videos: FeedVideo[]; nextCursor: string | null }
const trending = '/api/v1/discovery/trending'

async function waitForFrame(page: Page, id: string) {
  await page.waitForFunction((publicId) => performance.getEntriesByName('mediaflow:watch:first-frame')
    .some((entry) => (entry as PerformanceMeasure).detail === publicId), id)
}

async function seedRankedVideos(request: APIRequestContext, headers: Record<string, string>, ids: string[]) {
  const currentRank = await checked<FeedVideo[]>(await request.get(trending))
  const cutoff = currentRank.length === 50 ? currentRank.at(-1) : undefined
  const minimumScore = cutoff ? cutoff.likeCount + 2 * cutoff.bookmarkCount + 2 * cutoff.commentCount : 0
  const commentsToQualify = Math.floor(minimumScore / 2) + 1
  for (const id of ids) {
    for (let index = 0; index < commentsToQualify; index++) {
      await checked(await request.post(`/api/v1/feed/${id}/comments`, {
        headers: { ...headers, 'Idempotency-Key': randomUUID() },
        data: { content: `Ranking sample ${index + 1}` },
      }))
    }
  }
}

test('follow, search, topics and trending use published records with stable cursors', async ({ request }) => {
  const creator = await login(request)
  const viewer = await login(request, 'viewer')
  const author = await checked<Author>(await request.get('/api/v1/authors/creator', { headers: viewer }))
  const other = await checked<Author>(await request.get('/api/v1/authors/viewer'))
  const followPath = `/api/v1/me/following/${author.id}`
  const nonce = randomUUID().slice(0, 8)
  const topic = `话题${nonce}`
  const firstTitle = `测量%字段_ ${nonce} #${topic}`
  const old = await publishFixture(request, creator, firstTitle, fixture('preview.mp4'))
  const fresh = await publishFixture(request, creator, `测量x字段y ${nonce} ＃${topic}`, fixture('preview.mp4'))
  const outside = await publishFixture(request, viewer, `其他作者 ${nonce}`, fixture('preview.mp4'))
  const draft = await register(request, creator, `测量%字段_ 私有 ${nonce} #${topic}`)
  try {
    expect((await request.get('/api/v1/feed/following')).status()).toBe(401)
    expect((await request.put(followPath)).status()).toBe(401)
    expect((await request.put(`/api/v1/me/following/${other.id}`, { headers: viewer })).status()).toBe(400)
    const follows = await Promise.all([1, 2, 3].map(() => request.put(followPath, { headers: viewer })))
    const states = await Promise.all(follows.map(checked<{ following: boolean; followerCount: number }>))
    const count = author.followerCount + Number(!author.followedByViewer)
    for (const state of states) expect(state).toEqual({ following: true, followerCount: count })
    expect(await checked<Author>(await request.get('/api/v1/authors/creator'))).toMatchObject({
      followerCount: count, followedByViewer: false,
    })
    expect(await checked<Author>(await request.get('/api/v1/authors/creator', { headers: viewer }))).toMatchObject({
      followerCount: count, followedByViewer: true,
    })
    const following = await checked<FeedPage>(await request.get('/api/v1/feed/following', {
      headers: viewer, params: { limit: 1 },
    }))
    expect(following.items.map(({ videoId }) => videoId)).toEqual([fresh.videoId])
    expect(following.nextCursor).toBeTruthy()
    const next = await checked<FeedPage>(await request.get('/api/v1/feed/following', {
      headers: viewer, params: { limit: 1, cursor: following.nextCursor! },
    }))
    expect(next.items.map(({ videoId }) => videoId)).toEqual([old.videoId])
    expect(next.items[0]).toMatchObject({ authorUsername: 'creator', tags: [topic] })
    const followers = await checked<{ items: Author[] }>(await request.get('/api/v1/authors/creator/followers'))
    const followed = await checked<{ items: Author[] }>(await request.get('/api/v1/authors/viewer/following'))
    expect(followers.items.some(({ id }) => id === other.id)).toBeTruthy()
    expect(followed.items.some(({ id }) => id === author.id)).toBeTruthy()

    const topicUrl = `/api/v1/discovery/topics/${encodeURIComponent(topic)}`
    const tagged = await checked<TopicPage>(await request.get(topicUrl, { params: { limit: 1 } }))
    expect(tagged).toMatchObject({ tag: topic, videoCount: 2, items: [{ videoId: fresh.videoId }] })
    const older = await checked<TopicPage>(await request.get(topicUrl, { params: { limit: 1, cursor: tagged.nextCursor! } }))
    expect(older.items.map(({ videoId }) => videoId)).toEqual([old.videoId])
    expect(older.nextCursor).toBeNull()
    const literal = await checked<Search>(await request.get('/api/v1/discovery/search', { params: { q: '测量%字段_' } }))
    expect(literal.videos.map(({ videoId }) => videoId)).toContain(old.videoId)
    expect(literal.videos.map(({ videoId }) => videoId)).not.toContain(fresh.videoId)
    expect(literal.videos.map(({ videoId }) => videoId)).not.toContain(draft.videoId)
    const byAuthor = await checked<Search>(await request.get('/api/v1/discovery/search', { params: { q: '@CREATOR' } }))
    expect(byAuthor.authors.map(({ id }) => id)).toContain(author.id)

    await seedRankedVideos(request, viewer, [old.videoId, fresh.videoId])
    await checked(await request.put(`/api/v1/feed/${old.videoId}/likes`, { headers: viewer }))
    await expect.poll(async () => {
      const ranked = await checked<FeedVideo[]>(await request.get(trending))
      return ranked.map(({ videoId }) => videoId).filter(id => id === old.videoId || id === fresh.videoId)
    }, { timeout: 10_000 }).toEqual([old.videoId, fresh.videoId])
    await checked(await request.delete(`/api/v1/videos/${old.videoId}/publication`, { headers: creator }))
    expect(await checked<TopicPage>(await request.get(topicUrl))).toMatchObject({
      videoCount: 1, items: [{ videoId: fresh.videoId }],
    })
    const withdrawn = await checked<Search>(await request.get('/api/v1/discovery/search', { params: { q: topic } }))
    expect(withdrawn.videos.map(({ videoId }) => videoId)).toEqual([fresh.videoId])
    const removed = await checked<{ following: boolean }>(await request.delete(followPath, { headers: viewer }))
    expect(removed.following).toBe(false)
    const unfollowed = await checked<FeedPage>(await request.get('/api/v1/feed/following', { headers: viewer }))
    expect(unfollowed.items.some(({ authorId }) => authorId === author.id)).toBe(false)
  } finally {
    await request[author.followedByViewer ? 'put' : 'delete'](followPath, { headers: viewer })
    for (const video of [old, fresh, outside]) {
      await request.delete(`/api/v1/videos/${video.videoId}/publication`, { headers: video === outside ? viewer : creator })
    }
  }
})

test('Studio tags, author links, following and search open the correct playable Feed clip', async ({ page, browser, request, baseURL }) => {
  test.setTimeout(90_000)
  const creator = await login(request)
  const viewer = await login(request, 'viewer')
  const author = await checked<Author>(await request.get('/api/v1/authors/creator', { headers: viewer }))
  const followPath = `/api/v1/me/following/${author.id}`
  const tag = `示例${randomUUID().slice(0, 8)}`
  const title = `工作台话题 ${tag}`
  await page.goto('/studio/upload')
  await page.getByLabel('账号').fill('creator')
  await page.getByLabel('密码', { exact: true }).fill(password('creator'))
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByLabel('作品标题').fill(title)
  await page.getByLabel('话题标签（可选）').fill(`＃${tag} #MediaFlow`)
  await page.getByLabel('选择 MP4 文件').setInputFiles(fixture('preview.mp4'))
  const registration = page.waitForResponse((response) => response.status() === 201
    && response.url().endsWith('/api/v1/videos') && response.request().method() === 'POST')
  await page.getByRole('button', { name: '开始上传' }).click()
  const { videoId, tags } = await (await registration).json()
  expect(tags).toEqual(['mediaflow', tag])
  const publication = `/api/v1/videos/${videoId}/publication`
  const context = await browser.newContext({ baseURL, viewport: { width: 1320, height: 900 } })
  try {
    await expect(page.getByRole('status')).toHaveText('已确认上传')
    await page.getByRole('link', { name: '查看我的作品' }).click()
    const row = page.getByRole('row').filter({ hasText: title })
    await row.getByRole('button', { name: '发布', exact: true }).click()
    await expect(row).toContainText('已发布')

    await checked(await request.delete(followPath, { headers: viewer }))
    const guest = await context.newPage()
    await guest.goto(`/watch/${videoId}`)
    await waitForFrame(guest, videoId)
    await guest.getByRole('link', { name: '作者 creator' }).click()
    await expect(guest).toHaveURL(/\/@creator$/)
    await guest.getByRole('link', { name: `播放 ${title}` }).click()
    await waitForFrame(guest, videoId)
    await guest.getByRole('link', { name: '作者 creator' }).click()
    await guest.getByRole('button', { name: '关注', exact: true }).click()
    await guest.getByLabel('账号').fill('viewer')
    await guest.getByLabel('密码', { exact: true }).fill(password('viewer'))
    await guest.getByRole('button', { name: '登录', exact: true }).click()
    await expect(guest).toHaveURL(/\/@creator$/)
    await guest.getByRole('button', { name: '关注', exact: true }).click()
    await expect(guest.getByRole('button', { name: '已关注', exact: true })).toBeVisible()
    await guest.goto('/following')
    await waitForFrame(guest, videoId)

    await guest.getByRole('button', { name: '搜索', exact: true }).click()
    const search = guest.getByRole('dialog').getByRole('textbox')
    await search.fill(tag)
    await search.press('Enter')
    await expect(guest).toHaveURL(/\/search\?q=/)
    await guest.getByRole('button', { name: new RegExp(title) }).click()
    await expect(guest).toHaveURL(new RegExp(`/watch/${videoId}$`))
    await waitForFrame(guest, videoId)
    await guest.getByRole('link', { name: `#${tag}`, exact: true }).click()
    await expect(guest.getByRole('heading', { name: `#${tag}`, exact: true })).toBeVisible()
    await guest.getByRole('link', { name: `播放 ${title}`, exact: true }).click()
    await waitForFrame(guest, videoId)

    await seedRankedVideos(request, viewer, [videoId])
    await expect.poll(async () => {
      const ranked = await checked<FeedVideo[]>(await request.get(trending))
      return ranked.some(video => video.videoId === videoId)
    }, { timeout: 10_000 }).toBe(true)
    await guest.goto('/explore')
    await expect(guest.getByRole('button', { name: '近七天热榜', exact: true })).toBeVisible()
    await guest.getByRole('link', { name: `播放 ${title}`, exact: true }).click()
    await waitForFrame(guest, videoId)
  } finally {
    await context.close()
    await request[author.followedByViewer ? 'put' : 'delete'](followPath, { headers: viewer })
    await request.delete(publication, { headers: creator })
  }
})
