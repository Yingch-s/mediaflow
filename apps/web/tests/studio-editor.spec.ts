import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext } from '@playwright/test'
import type { FeedVideo, PlaybackLink } from '../src/api'
import { checked, login, playback, publishFixture, register } from './feed-fixtures'
import { fixture, password } from './settings'

const base = '/api/v1'
const description = '从山顶拍摄的片段。\n使用原始视频。'
type Metadata = { videoId: string; title: string; description: string; tags: string[]; publishedAt: string | null; revision: number }
type Overview = { totals: Record<string, number>; recent: { videoId: string; title: string }[] }

async function newCreator(request: APIRequestContext) {
  const username = `studio_${randomUUID().slice(0, 10)}`
  const secret = 'Studio editor test 1!'
  const session = await checked<{ accessToken: string }>(await request.post(`${base}/auth/register`, {
    data: { username, password: secret, displayName: username },
  }))
  return { username, secret, headers: { Authorization: 'Bearer ' + session.accessToken } }
}

test('overview and revisioned metadata keep counters, old links and source bytes intact', async ({ request }) => {
  const [creator, viewer] = await Promise.all([newCreator(request), login(request, 'viewer')])
  const owner = creator.headers
  const clip = await publishFixture(request, owner, 'Studio editor #oldstudio', fixture('preview.mp4'))
  const video = `${base}/videos/${clip.videoId}`
  const feed = `${base}/feed/${clip.videoId}`
  const metadata = video + '/metadata'
  const publication = video + '/publication'
  const overview = `${base}/videos/overview`

  try {
    expect((await request.get(overview)).status()).toBe(401)
    const draft = await register(request, owner, 'Studio editor draft')
    expect((await request.get(`${base}/videos/${draft.videoId}/preview`, { headers: owner })).status()).toBe(404)
    expect((await request.get(metadata, { headers: viewer })).status()).toBe(404)
    expect((await request.get(video + '/preview', { headers: viewer })).status()).toBe(404)
    await checked(await request.put(feed + '/likes', { headers: viewer }))
    await checked(await request.put(feed + '/bookmarks', { headers: viewer }))
    await checked(await request.post(feed + '/comments', {
      headers: { ...viewer, 'Idempotency-Key': randomUUID() }, data: { content: '已核对评论计数' },
    }))
    const summary = await checked<Overview>(await request.get(overview, { headers: owner }))
    expect(summary.totals).toMatchObject({ works: 2, published: 1, waitingForUpload: 1, likes: 1, bookmarks: 1, comments: 1 })
    expect(summary.recent.map(item => item.videoId)).toEqual([draft.videoId, clip.videoId])

    const old = await checked<Metadata>(await request.get(metadata, { headers: owner }))
    expect(old).toMatchObject({ videoId: clip.videoId, description: '', revision: 0, tags: [] })
    const before = await checked<FeedVideo>(await request.get(feed))
    await checked(await request.get(feed))
    expect(before.tags).toContain('oldstudio')
    const signed = await playback(request, clip.videoId)
    const range = { Range: 'bytes=0-63' }
    const firstBytes = await request.get(signed.playbackUrl, { headers: range })
    expect(firstBytes.status()).toBe(206)
    const input = { revision: old.revision, title: 'Published edit #newstudio', description, tags: ['山顶'] }
    expect((await request.put(metadata, { headers: viewer, data: input })).status()).toBe(404)
    expect((await request.put(metadata, { headers: owner, data: { ...input, title: '' } })).status()).toBe(400)
    const sent = await checked<Metadata>(await request.put(metadata, { headers: owner, data: input }))
    expect(sent).toMatchObject({ videoId: clip.videoId, publishedAt: old.publishedAt, revision: 1, description, tags: ['山顶'] })
    expect(await checked(await request.put(metadata, { headers: owner, data: input }))).toEqual(sent)
    const changed = await checked<FeedVideo>(await request.get(feed))
    expect(changed).toMatchObject({ title: input.title, publishedAt: before.publishedAt, description, likeCount: 1, bookmarkCount: 1, commentCount: 1 })
    expect(changed.tags).toEqual(['newstudio', '山顶'])
    const share = await checked<{ items: FeedVideo[] }>(await request.get(`${base}/feed?startAt=${clip.videoId}`))
    expect(share.items[0]).toMatchObject({ videoId: clip.videoId, title: input.title, description })
    const topic = await checked<{ items: FeedVideo[] }>(await request.get(`${base}/discovery/topics/newstudio`))
    expect(topic.items.some(item => item.videoId === clip.videoId)).toBe(true)
    const newSigned = await playback(request, clip.videoId)
    expect(new URL(newSigned.playbackUrl).searchParams.get('versionId')).toBe(new URL(signed.playbackUrl).searchParams.get('versionId'))
    const oldLink = await request.get(signed.playbackUrl, { headers: range })
    expect(oldLink.status()).toBe(206)
    expect(await oldLink.body()).toEqual(await firstBytes.body())

    const responses = await Promise.all(['编辑一', '编辑二'].map(title => request.put(metadata, {
      headers: owner, data: { ...input, title, revision: sent.revision },
    })))
    expect(responses.map(response => response.status()).sort()).toEqual([200, 409])
    expect(await responses.find(response => response.status() === 409)!.json()).toMatchObject({ code: 'metadata_changed' })
    const winner = await checked<Metadata>(await request.get(metadata, { headers: owner }))
    expect(winner.revision).toBe(2)
    await checked(await request.delete(publication, { headers: owner }))
    expect((await request.get(feed)).status()).toBe(404)
    const preview = await checked<PlaybackLink>(await request.get(video + '/preview', { headers: owner }))
    const previewBytes = await request.get(preview.playbackUrl, { headers: range })
    expect(previewBytes.status()).toBe(206)
    expect(await previewBytes.body()).toEqual(await firstBytes.body())
  } finally {
    await checked(await request.delete(publication, { headers: owner }))
  }
})

test('Studio retains its overview and editor entrances on mobile and serves the changed feed card', async ({ page, request }) => {
  const creator = await newCreator(request)
  const title = `Studio web ${randomUUID()}`
  const clip = await publishFixture(request, creator.headers, title, fixture('preview.mp4'))
  const path = '/vibelystudio/upload/post/' + clip.videoId
  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(path)
    await expect(page).toHaveURL(/\/login\?/)
    await page.getByLabel('账号', { exact: true }).fill(creator.username)
    await page.getByLabel('密码', { exact: true }).fill(creator.secret)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(path + '$'))
    await expect(page.getByRole('heading', { name: '编辑作品' })).toBeVisible()
    await expect(page.getByLabel('标题', { exact: true })).toHaveValue(title)
    await expect.poll(() => page.locator('video').evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThan(0)
    await page.getByLabel('标题', { exact: true }).fill('工作台更新后的标题')
    await page.getByLabel('作品说明', { exact: true }).fill(description)
    await page.getByLabel('话题', { exact: true }).fill('工作台 山顶')
    await page.getByRole('button', { name: '保存更改' }).click()
    await expect(page.getByRole('status')).toHaveText('已保存')
    await page.getByRole('link', { name: '查看已发布作品' }).click()
    await expect(page).toHaveURL(new RegExp('/watch/' + clip.videoId + '$'))
    await expect(page.getByRole('heading', { name: '工作台更新后的标题' })).toBeVisible()
    await expect(page.getByText('从山顶拍摄的片段。', { exact: false })).toBeVisible()
    await page.waitForFunction(id => performance.getEntriesByName('mediaflow:watch:first-frame')
      .some(entry => (entry as PerformanceMeasure).detail === id), clip.videoId, { timeout: 10000 })
    await page.goto('/vibelystudio')
    await expect(page.locator('[data-metric="published"]')).toHaveText('1')
    await page.getByRole('link', { name: '编辑 工作台更新后的标题' }).click()
    await expect(page).toHaveURL(new RegExp(path + '$'))
    await expect(page.getByLabel('作品说明', { exact: true })).toHaveValue(description)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.getByRole('link', { name: '我的作品', exact: true }).last().click()
    await expect(page.getByRole('row').filter({ hasText: '工作台更新后的标题' }).getByRole('link', { name: '编辑' })).toBeVisible()
  } finally {
    await checked(await request.delete(`${base}/videos/${clip.videoId}/publication`, { headers: creator.headers }))
  }
})
