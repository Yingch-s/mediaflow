import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext } from '@playwright/test'
import type { AccountProfile } from '../src/api'
import { checked, publishFixture } from './feed-fixtures'
import { fixture } from './settings'

const api = '/api/v1'
const studio = api + '/studio/analytics'
const telemetry = (id: string) => `${api}/feed/${id}/telemetry`
const publication = (id: string) => `${api}/videos/${id}/publication`
type Stats = { plays: number; watchedMs: number; completed: number; likes: number; bookmarks: number; comments: number; shares: number; follows: number }
type Analytics = { from: string; to: string; totals: Stats; points: { day: string; stats: Stats }[];
  sources: Record<string, number>; audiences: Record<string, number>; followers: number;
  topWorks: { id: string; stats: Stats }[]; work: { id: string; published: boolean } | null }

async function account(request: APIRequestContext) {
  const username = `analytics_${randomUUID().slice(0, 10)}`
  const password = 'Studio analytics test 1!'
  const login = await checked<{ accessToken: string }>(await request.post(api + '/auth/register', {
    data: { username, password, displayName: username },
  }))
  const headers = { Authorization: 'Bearer ' + login.accessToken }
  const profile = await checked<AccountProfile>(await request.get(api + '/me/profile', { headers }))
  return { username, password, headers, id: profile.id }
}

function sample(request: APIRequestContext, video: string, playbackId: string, watchedMs: number,
                { durationMs = 10000, ended = false, source = 'direct', headers }: {
                  durationMs?: number; ended?: boolean; source?: string; headers?: Record<string, string>
                } = {}) {
  return request.post(telemetry(video) + '/playback', { headers, data: { playbackId, watchedMs, durationMs, ended, source } })
}

test('analytics reconcile concurrent playback samples with exact interactions and visibility', async ({ request }) => {
  const [creator, viewer] = await Promise.all([account(request), account(request)])
  const first = await publishFixture(request, creator.headers, 'Analytics first', fixture('preview.mp4'))
  const second = await publishFixture(request, creator.headers, 'Analytics second', fixture('preview.mp4'))
  const channel = () => request.get(studio + '?days=7', { headers: creator.headers }).then(checked<Analytics>)
  const details = (id: string) => request.get(studio + '/videos/' + id, { headers: creator.headers }).then(checked<Analytics>)
  try {
    expect((await request.get(studio)).status()).toBe(401)
    expect((await request.get(studio + '?days=8', { headers: creator.headers })).status()).toBe(400)
    expect((await request.get(studio + '/videos/' + first.videoId, { headers: viewer.headers })).status()).toBe(404)
    expect((await sample(request, first.videoId, 'invalid', 2200)).status()).toBe(400)
    expect((await sample(request, first.videoId, randomUUID(), 2200, { source: 'invalid' })).status()).toBe(400)
    expect((await sample(request, first.videoId, randomUUID(), 1000)).status()).toBe(204)
    expect((await sample(request, first.videoId, randomUUID(), 3000, { headers: creator.headers })).status()).toBe(204)
    expect((await details(first.videoId)).totals.plays).toBe(0)
    const id = randomUUID()
    const updates = await Promise.all([
      sample(request, first.videoId, id, 2500),
      sample(request, first.videoId, id, 6100),
      sample(request, first.videoId, id, 9300, { ended: true }),
    ])
    expect(updates.map(response => response.status())).toEqual([204, 204, 204])
    expect((await sample(request, first.videoId, id, 2000, { source: 'other' })).status()).toBe(204)
    expect((await details(first.videoId)).totals).toMatchObject({ plays: 1, watchedMs: 9300, completed: 1 })

    await checked(await request.put(`${api}/me/following/${creator.id}`, { headers: viewer.headers }))
    expect((await sample(request, first.videoId, randomUUID(), 2300, { source: 'following', headers: viewer.headers })).status()).toBe(204)
    expect((await sample(request, second.videoId, randomUUID(), 500, { source: 'topic', durationMs: 900 })).status()).toBe(204)
    const shareId = randomUUID()
    for (const id of [shareId, shareId, randomUUID()]) {
      expect((await request.post(telemetry(first.videoId) + '/share', { data: { shareId: id, method: 'copy' } })).status()).toBe(204)
    }
    const root = `${api}/feed/${first.videoId}`
    await checked(await request.put(root + '/likes', { headers: viewer.headers }))
    await checked(await request.put(root + '/bookmarks', { headers: viewer.headers }))
    await checked(await request.post(root + '/comments', {
      headers: { ...viewer.headers, 'Idempotency-Key': randomUUID() }, data: { content: '真实评论事实' },
    }))
    await checked(await request.put(api + '/me/privacy', { headers: creator.headers, data: { privateAccount: true } }))
    expect((await sample(request, first.videoId, randomUUID(), 2500)).status()).toBe(404)
    expect((await request.post(telemetry(first.videoId) + '/share', { data: { shareId: randomUUID(), method: 'copy' } })).status()).toBe(404)
    expect((await sample(request, first.videoId, randomUUID(), 2500, { source: 'friends', headers: viewer.headers })).status()).toBe(204)

    const report = await channel()
    expect(report.points).toHaveLength(7)
    expect(report.totals).toEqual({ plays: 4, watchedMs: 14600, completed: 1, likes: 1, bookmarks: 1, comments: 1, shares: 2, follows: 1 })
    expect(report.points.at(-1)?.stats).toEqual(report.totals)
    expect(report.sources).toEqual({ direct: 1, following: 1, friends: 1, topic: 1 })
    expect(report.audiences).toEqual({ guest: 2, follower: 2 })
    expect(report.followers).toBe(1)
    expect(report.topWorks.map(work => work.id)).toEqual([first.videoId, second.videoId])
    const privateReport = await details(first.videoId)
    expect(privateReport.totals.plays).toBe(3)
    expect(privateReport.totals.follows).toBe(0)
    expect ((await checked<Analytics>(await request.get(studio + '?days=28', { headers: creator.headers }))).points).toHaveLength(28)
    await checked(await request.delete(root + '/likes', { headers: viewer.headers }))
    expect((await channel()).totals.likes).toBe(0)
    await checked(await request.delete(publication(first.videoId), { headers: creator.headers }))
    expect((await sample(request, first.videoId, randomUUID(), 2500, { headers: viewer.headers })).status()).toBe(404)
    expect((await details(first.videoId))).toMatchObject({ work: { published: false }, totals: { plays: 3 } })
  } finally {
    await checked(await request.delete(publication(first.videoId), { headers: creator.headers }))
    await checked(await request.delete(publication(second.videoId), { headers: creator.headers }))
  }
})

test('real browser playback and copying a share link are visible on both Studio analysis pages', async ({ page, request }) => {
  test.setTimeout(50_000)
  const creator = await account(request)
  const clip = await publishFixture(request, creator.headers, '真实播放分析样片', fixture('transcode.mp4'))
  const stats = () => request.get(studio + '/videos/' + clip.videoId, { headers: creator.headers }).then(checked<Analytics>)
  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto('/watch/' + clip.videoId)
    const player = page.getByLabel('播放 真实播放分析样片', { exact: true })
    await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.readyState)).toBeGreaterThan(0)
    await player.evaluate((video: HTMLVideoElement) => {
      video.pause()
      video.currentTime = video.duration - 0.3
    })
    await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.seeking)).toBe(false)
    expect((await stats()).totals.plays).toBe(0)
    await player.evaluate((video: HTMLVideoElement) => {
      video.currentTime = 0
      return video.play()
    })
    await expect.poll(async () => (await stats()).totals.plays, { timeout: 10_000 }).toBe(1)
    const play = await stats()
    expect(play.totals.watchedMs).toBeGreaterThanOrEqual(2000)
    expect(play.sources).toEqual({ direct: 1 })
    expect(play.audiences).toEqual({ guest: 1 })
    await page.getByRole('button', { name: '分享', exact: true }).click()
    await page.getByRole('button', { name: '复制链接', exact: true }).click()
    await expect.poll(async () => (await stats()).totals.shares).toBe(1)

    const videoPage = '/vibelystudio/analytics/' + clip.videoId
    await page.goto(videoPage + '?days=28')
    await expect(page).toHaveURL(/\/login\?/)
    await page.getByLabel('账号', { exact: true }).fill(creator.username)
    await page.getByLabel('密码', { exact: true }).fill(creator.password)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(videoPage + '\\?days=28$'))
    await expect(page.getByRole('heading', { name: '作品分析' })).toBeVisible()
    await expect(page.locator('[data-metric="plays"]')).toHaveText('1')
    await expect(page.locator('[data-metric="shares"]')).toHaveText('1')
    await expect(page.getByText('直接打开作品', { exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.getByRole('link', { name: '全部作品分析' }).click()
    await expect(page.getByRole('heading', { name: '创作者分析' })).toBeVisible()
    await expect(page.getByRole('link', { name: clip.title })).toHaveAttribute('href', videoPage + '?days=28')
    await page.getByRole('button', { name: '概览', exact: true }).click()
    await expect(page.locator('[data-metric="plays"]')).toHaveText('1')
    await page.goto('/vibelystudio/posts')
    const row = page.getByRole('row').filter({ hasText: clip.title })
    await expect(row.getByRole('link', { name: '分析', exact: true })).toHaveAttribute('href', videoPage)
  } finally {
    await checked(await request.delete(publication(clip.videoId), { headers: creator.headers }))
  }
})
