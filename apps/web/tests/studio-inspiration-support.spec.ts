import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { FeedVideo } from '../src/api'
import { checked, publishFixture } from './feed-fixtures'
import { moderationAccount, publishedPhoto } from './moderation-fixtures'
import { publishedWork } from './photo-fixtures'
import { fixture } from './settings'

const base = '/api/v1'
const inspiration = base + '/studio/inspiration'
const studio = '/vibelystudio/inspiration'
const feed = base + '/feed/'
const privacy = '/legal/page/row/privacy-policy'
type Actor = Awaited<ReturnType<typeof moderationAccount>>
type Topic = { tag: string; videoCount: number }
type Discovery = { works: { video: FeedVideo; saved: boolean }[]; topics: Topic[] }

async function signIn(page: Page, actor: Actor) {
  await page.getByLabel('账号', { exact: true }).fill(actor.credentials.username)
  await page.getByLabel('密码', { exact: true }).fill(actor.credentials.password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
}

function open(api: APIRequestContext, actor: Actor) {
  return api.get(inspiration, { headers: actor.headers }).then(checked<Discovery>)
}

test('Studio inspiration uses the public ranking and keeps bookmarks private after a work is withdrawn', async ({ request }) => {
  const [author, observer, privateAuthor] = await Promise.all([
    moderationAccount(request), moderationAccount(request), moderationAccount(request),
  ])
  const tag = 'studio' + randomUUID().slice(0, 8)
  await checked(await request.put(base + '/me/privacy', { headers: privateAuthor.headers, data: { privateAccount: true } }))
  const [work, hidden] = await Promise.all([
    publishedPhoto(request, author.headers, '公开创作灵感 ' + tag),
    publishedPhoto(request, privateAuthor.headers, '私密创作灵感 ' + tag),
  ])
  try {
    expect((await request.get(inspiration)).status()).toBe(401)
    for (const actor of [observer, author, privateAuthor]) {
      await checked(await request.put(feed + work + '/likes', { headers: actor.headers }))
    }
    await checked(await request.put(feed + work + '/bookmarks', { headers: observer.headers }))
    await expect.poll(async () => (await open(request, observer)).works.some(row => row.video.videoId === work),
      { timeout: 15_000 }).toBe(true)
    const [a, b, ranked, topics] = await Promise.all([
      open(request, observer), open(request, author),
      request.get(base + '/discovery/trending?limit=24').then(checked<FeedVideo[]>),
      request.get(base + '/discovery/topics?limit=20').then(checked<Topic[]>),
    ])
    expect(a.works.map(row => row.video.videoId)).toEqual(ranked.map(row => row.videoId))
    expect(a.topics).toEqual(topics)
    expect(a.works.find(row => row.video.videoId === work)).toMatchObject({ saved: true })
    expect(b.works.find(row => row.video.videoId === work)).toMatchObject({ saved: false })
    expect(a.works.some(row => row.video.videoId === hidden)).toBe(false)
    await checked(await request.delete(publishedWork(work), { headers: author.headers }))
    expect((await open(request, observer)).works.some(row => row.video.videoId === work)).toBe(false)
  } finally {
    await request.delete(publishedWork(work), { headers: author.headers })
    await request.delete(publishedWork(hidden), { headers: privateAuthor.headers })
  }
})

test('studio inspiration restores a deep link, retries data and opens a saved or trending work on mobile', async ({ page, request }) => {
  const [viewer, author, booster] = await Promise.all([
    moderationAccount(request), moderationAccount(request), moderationAccount(request),
  ])
  const tag = 'sample' + randomUUID().slice(0, 8)
  const title = '创作片段 #' + tag
  const { videoId } = await publishFixture(request, author.headers, title, fixture('preview.mp4'))
  try {
    await checked(await request.put(feed + videoId + '/likes', { headers: viewer.headers }))
    for (const actor of [author, booster]) {
      await checked(await request.put(feed + videoId + '/likes', { headers: actor.headers }))
      await checked(await request.put(feed + videoId + '/bookmarks', { headers: actor.headers }))
    }
    await expect.poll(async () => (await open(request, viewer)).works.find(row => row.video.videoId === videoId)?.video.tags,
      { timeout: 15_000 }).toContain(tag)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.route('**/api/v1/studio/inspiration', route => route.fulfill({ status: 503, json: { code: 'temporary' } }), { times: 1 })
    await page.goto(studio + '?category=' + tag)
    await expect(page).toHaveURL(/\/login\?redirect_url=/)
    await signIn(page, viewer)
    await expect(page).toHaveURL(new RegExp(studio + '\\?category=' + tag + '$'))
    await expect(page.getByRole('heading', { name: '创作灵感' })).toBeVisible()
    await page.getByRole('button', { name: '重试', exact: true }).click()
    const card = page.getByRole('article', { name: title, exact: true })
    await expect(card).toBeVisible()
    await expect(page.getByLabel('按话题筛选')).toHaveValue(tag)
    await expect(page.getByRole('article')).toHaveCount(1)
    await card.getByRole('button', { name: '收藏 ' + title, exact: true }).click()
    await expect(card.getByRole('button', { name: '取消收藏 ' + title, exact: true })).toBeVisible()
    await page.getByRole('button', { name: '已收藏' }).click()
    await expect(card).toBeVisible()
    await page.reload()
    await expect(card.getByRole('button', { name: '取消收藏 ' + title, exact: true })).toBeVisible()
    await card.getByRole('link').click()
    await expect(page).toHaveURL(new RegExp('/watch/' + videoId + '$'))
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
    await page.goto(studio + '?tab=recommended')
    const firstTopic = page.locator('a[href^="/tag/"]').first()
    await expect(firstTopic).toBeVisible()
    await firstTopic.click()
    await expect(page).toHaveURL(/\/tag\//)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.goto('/vibelystudio')
    await page.getByRole('button', { name: 'Studio 菜单' }).click()
    await page.getByRole('link', { name: '创作灵感', exact: true }).click()
    await expect(page).toHaveURL(/\/vibelystudio\/inspiration$/)
    await page.setViewportSize({ width: 1366, height: 900 })
    await page.goto('/vibelystudio')
    await page.getByRole('link', { name: '创作灵感', exact: true }).click()
    await expect(page).toHaveURL(/\/vibelystudio\/inspiration$/)
    await expect(page.getByRole('link', { name: '创作灵感', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByLabel('功能接入状态')).toHaveCount(0)
  } finally {
    await request.delete(publishedWork(videoId), { headers: author.headers })
  }
})

test('guests can use the help index, working policy links and established account and chat entrances', async ({ page }) => {
  await page.goto('/')
  const navigation = page.getByRole('navigation', { name: '帮助与政策' })
  await navigation.getByRole('link', { name: '帮助中心' }).click()
  await expect(page.getByRole('heading', { name: '帮助中心' })).toBeVisible()
  await page.getByLabel('搜索帮助').fill('申诉')
  await expect(page.getByText('没有匹配的问题。')).toHaveCount(0)
  await page.getByRole('link', { name: '提交或查询申诉' }).click()
  await expect(page).toHaveURL(/\/account\/appeal$/)
  await page.goto('/support')
  await page.getByLabel('搜索帮助').fill('zxq-不匹配')
  await expect(page.getByRole('status')).toHaveText('没有匹配的问题。')
  await page.getByRole('link', { name: '隐私与数据', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(privacy + '$'))
  await expect(page.getByRole('heading', { name: 'MediaFlow 隐私与数据' })).toBeVisible()
  await page.getByRole('navigation', { name: '目录' }).getByRole('link', { name: '导出、停用与删除' }).click()
  await expect(page).toHaveURL(/#account-controls$/)
  await expect(page.getByLabel('功能接入状态')).toHaveCount(0)
  await page.getByRole('link', { name: '使用规则', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'MediaFlow 使用规则' })).toBeVisible()
  await expect(page.getByRole('link', { name: '提交或查询申诉' })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/support#attachments')
  await expect(page.locator('details#attachments')).toHaveAttribute('open', '')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.getByRole('link', { name: '打开私信' }).click()
  await expect(page).toHaveURL(/\/login\?redirect_url=%2Fmessages$/)
})
