import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { AccountProfile, FeedPage, FeedVideo, Login, PlaybackLink } from '../src/api'
import { checked, login, publishFixture } from './feed-fixtures'
import { fixture, password } from './settings'

const registrationPath = '/api/v1/auth/register'
const mePath = '/api/v1/me/profile'
const monitorPath = '/api/v1/admin/monitor'
const syntheticPassword = 'MediaFlow account test 1!'
const nonce = () => randomUUID().slice(0, 9)
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` })

async function registerAccount(request: APIRequestContext, username = `user_${nonce()}`) {
  const access = await checked<Login>(await request.post(registrationPath, {
    data: { username, password: syntheticPassword, displayName: `测试账号 ${username}` },
  }))
  const auth = bearer(access.accessToken)
  return { auth, profile: await checked<AccountProfile>(await request.get(mePath, { headers: auth })) }
}

async function loginBrowser(page: Page, username: string, secret: string, path = '/login') {
  await page.goto(path)
  await page.getByLabel('账号', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(secret)
  await page.getByRole('button', { name: '登录', exact: true }).click()
}

test('registration, old aliases and revocation keep account IDs and roles authoritative', async ({ request, page }) => {
  const first = `artist_${nonce()}`
  const data = { username: first.toUpperCase(), password: syntheticPassword, displayName: '最初名称' }
  const racing = await Promise.all([request.post(registrationPath, { data }), request.post(registrationPath, { data })])
  expect(racing.map(response => response.status()).sort()).toEqual([201, 409])
  const active = await checked<Login>(racing.find(response => response.status() === 201)!)
  const headers = bearer(active.accessToken)
  const initial = await checked<AccountProfile>(await request.get(mePath, { headers }))
  expect(initial).toMatchObject({ username: first, displayName: '最初名称', privateAccount: false, role: 'USER' })
  expect((await request.post(registrationPath, { data: { ...data, username: `short_${nonce()}`, password: '🔒'.repeat(6) } })).status()).toBe(400)
  expect((await request.post(registrationPath, { data: { ...data, username: 'mediaflow-admin' } })).status()).toBe(409)
  expect((await request.get(monitorPath)).status()).toBe(401)
  const rejected = await request.get(monitorPath, { headers })
  expect(rejected.status()).toBe(403)
  expect(await rejected.json()).toMatchObject({ code: 'forbidden' })

  const next = `renamed_${nonce()}`
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 20
    canvas.height = 20
    const context = canvas.getContext('2d')!
    context.fillStyle = '#f64266'
    context.fillRect(0, 0, 20, 20)
    return canvas.toDataURL('image/jpeg')
  })
  const draft = { username: next, displayName: '新的显示名称', bio: '支持 Unicode 简介', avatarUrl: jpeg }
  expect((await request.put(mePath, { headers, data: { ...draft, avatarUrl: 'data:image/jpeg;base64,YmFk' } })).status()).toBe(400)
  const updated = await checked<AccountProfile>(await request.put(mePath, { headers, data: draft }))
  expect(updated).toMatchObject({ id: initial.id, username: next, displayName: draft.displayName, bio: draft.bio, role: 'USER' })
  const avatar = await request.get(updated.avatarUrl!)
  expect(avatar.headers()['content-type']).toBe('image/jpeg')
  expect((await avatar.body()).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
  expect(await checked(await request.get(`/api/v1/authors/${first}`))).toMatchObject({ id: initial.id, username: next, displayName: draft.displayName })
  expect((await request.post(registrationPath, { data: { ...data, username: first } })).status()).toBe(409)

  const second = await checked<Login>(await request.post('/api/v1/auth/login', { data: { username: next, password: syntheticPassword } }))
  const secondHeaders = bearer(second.accessToken)
  expect((await request.put('/api/v1/me/password', { headers, data: { currentPassword: 'wrong password', newPassword: 'changed password here' } })).status()).toBe(403)
  expect((await request.put('/api/v1/me/password', { headers, data: { currentPassword: syntheticPassword, newPassword: 'changed password here' } })).status()).toBe(204)
  expect((await request.get(mePath, { headers })).status()).toBe(401)
  expect((await request.get(mePath, { headers: secondHeaders })).status()).toBe(401)
  expect((await request.post('/api/v1/auth/login', { data: { username: next, password: syntheticPassword } })).status()).toBe(401)
  const fresh = await checked<Login>(await request.post('/api/v1/auth/login', { data: { username: next, password: 'changed password here' } }))
  const freshHeaders = bearer(fresh.accessToken)
  expect((await request.delete('/api/v1/auth/session', { headers: freshHeaders })).status()).toBe(204)
  expect((await request.get(mePath, { headers: freshHeaders })).status()).toBe(401)
})

test('private clips are gated across lists, shares, comments, HLS and signed playback', async ({ request, page }) => {
  const owner = await registerAccount(request, `private_${nonce()}`)
  const existing = await login(request, 'viewer')
  const later = await registerAccount(request, `follower_${nonce()}`)
  const follow = `/api/v1/me/following/${owner.profile.id}`
  await checked(await request.put(follow, { headers: existing }))
  const tag = `private${nonce().replace('-', '')}`
  const { videoId } = await publishFixture(request, owner.auth, `Hidden clip #${tag}`, fixture('preview.mp4'))
  const detail = `/api/v1/feed/${videoId}`
  const publish = `/api/v1/videos/${videoId}/publication`
  const author = `/api/v1/authors/${owner.profile.username}`
  const requests = '/api/v1/me/follow-requests'
  try {
    expect((await request.get(detail)).status()).toBe(200)
    const renamed = `updated_${nonce()}`
    await checked(await request.put(mePath, { headers: owner.auth, data: { username: renamed, displayName: '更新后的作者名' } }))
    expect(await checked<FeedVideo>(await request.get(detail))).toMatchObject({ authorUsername: renamed, authorDisplayName: '更新后的作者名' })
    for (let index = 0; index < 4; index++) {
      await checked(await request.post(`${detail}/comments`, {
        headers: { ...owner.auth, 'Idempotency-Key': randomUUID() }, data: { content: `热榜测试 ${index}` },
      }))
    }
    const ranking = '/api/v1/discovery/trending'
    await expect.poll(async () => (await checked<FeedVideo[]>(await request.get(ranking))).some(item => item.videoId === videoId),
      { timeout: 10_000 }).toBe(true)
    await checked(await request.put('/api/v1/me/privacy', { headers: owner.auth, data: { privateAccount: true } }))
    expect((await request.get(detail)).status()).toBe(404)
    expect((await request.get(detail, { headers: later.auth })).status()).toBe(404)
    expect((await request.get(`/api/v1/feed?startAt=${videoId}`)).status()).toBe(404)
    expect((await request.get(`${detail}/playback?format=hls`)).status()).toBe(404)
    expect((await request.get(`${detail}/hls/master.m3u8`, { headers: later.auth })).status()).toBe(404)
    expect((await request.get(`${detail}/comments`)).status()).toBe(404)
    expect((await request.put(`${detail}/likes`, { headers: later.auth })).status()).toBe(404)
    expect((await checked<FeedPage>(await request.get(`${author}/videos`))).items).toEqual([])
    expect((await checked<FeedPage>(await request.get(`/api/v1/discovery/topics/${tag}`))).items).toEqual([])
    expect((await checked<FeedVideo[]>(await request.get(ranking))).some(item => item.videoId === videoId)).toBe(false)
    expect((await checked<FeedPage>(await request.get('/api/v1/feed', { headers: existing }))).items.some(item => item.videoId === videoId)).toBe(false)
    expect((await checked<FeedPage>(await request.get('/api/v1/feed/following', { headers: existing }))).items.some(item => item.videoId === videoId)).toBe(true)

    const followState = await checked(await request.put(follow, { headers: later.auth }))
    expect(followState).toMatchObject({ requested: true, following: false })
    expect(await checked(await request.get(author, { headers: later.auth }))).toMatchObject({ privateAccount: true, followRequestPending: true })
    expect((await request.get(`${detail}/playback`, { headers: later.auth })).status()).toBe(404)
    const inbox = await checked<{ items: AccountProfile[] }>(await request.get(requests, { headers: owner.auth }))
    expect(inbox.items.map(item => item.id)).toEqual([later.profile.id])
    expect((await request.put(`${requests}/${later.profile.id}`, { headers: owner.auth })).status()).toBe(204)
    const allowed = await checked<PlaybackLink>(await request.get(`${detail}/playback?format=hls`, { headers: later.auth }))
    expect((await request.get(allowed.playbackUrl, { headers: { Range: 'bytes=0-31' } })).status()).toBe(206)
    expect((await checked<FeedPage>(await request.get(`/api/v1/feed?startAt=${videoId}`, { headers: later.auth }))).items[0].videoId).toBe(videoId)
    await loginBrowser(page, later.profile.username, syntheticPassword, `/login?${new URLSearchParams({ redirect_url: `/watch/${videoId}` })}`)
    await expect(page).toHaveURL(new RegExp(`/watch/${videoId}$`))
    await page.waitForFunction(id => performance.getEntriesByName('mediaflow:watch:first-frame')
      .some(mark => (mark as PerformanceMeasure).detail === id), videoId)
    expect((await request.get(`${detail}/comments`, { headers: later.auth })).status()).toBe(200)
    await checked(await request.put(`${detail}/bookmarks`, { headers: later.auth }))
    await checked(await request.delete(follow, { headers: later.auth }))
    const saved = await checked<{ items: unknown[] }>(await request.get('/api/v1/me/bookmarks', { headers: later.auth }))
    expect(saved.items).toEqual([])
    expect((await request.get(detail, { headers: later.auth })).status()).toBe(404)
  } finally {
    await checked(await request.delete(publish, { headers: owner.auth }))
    await checked(await request.delete(follow, { headers: existing }))
  }
})

test('Vibely signup, edit and settings pages use the new account API', async ({ page, request }) => {
  const username = `vibely_${nonce()}`
  await page.goto('/login')
  await page.getByRole('link', { name: '注册账号' }).click()
  await expect(page).toHaveURL(/\/signup/)
  await page.getByLabel('账号', { exact: true }).fill(username)
  await page.getByLabel('显示名称').fill('新账号显示名')
  await page.getByLabel('密码', { exact: true }).fill(syntheticPassword)
  await page.getByLabel('确认密码').fill(syntheticPassword)
  await page.getByRole('button', { name: '注册', exact: true }).click()
  await expect(page).toHaveURL(/\/profile$/)
  await page.getByRole('button', { name: /编辑资料|编辑个人资料|Edit profile|Chỉnh sửa hồ sơ/i }).first().click()
  await page.locator('#edit-profile-display-name').fill('Vibely 真实资料')
  await page.locator('#edit-profile-bio').fill('测试简介')
  const saved = page.waitForResponse(response => response.url().endsWith(mePath) && response.request().method() === 'PUT')
  await page.getByRole('button', { name: /^(保存|Save|Lưu)$/i }).click()
  const own = await (await saved).json() as AccountProfile
  expect(own.displayName).toBe('Vibely 真实资料')
  await page.goto('/settings')
  await expect(page.getByText('Vibely 真实资料', { exact: true })).toBeVisible()
  const privacy = page.getByRole('switch', { name: '私密账号' })
  await privacy.click()
  await expect(privacy).toHaveAttribute('aria-checked', 'true')
  const follower = await registerAccount(request)
  await checked(await request.put(`/api/v1/me/following/${own.id}`, { headers: follower.auth }))
  await page.reload()
  await expect(privacy).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByText(`@${follower.profile.username}`, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '通过', exact: true }).click()
  await expect(page.getByText('暂无待处理的申请')).toBeVisible()
  expect(await checked(await request.get(`/api/v1/authors/${username}`, { headers: follower.auth }))).toMatchObject({ followedByViewer: true })
})

test('administrator monitor shows real route metrics and a regular user is redirected', async ({ page, request, browser, baseURL }) => {
  test.setTimeout(65_000)
  const route = '/api/v1/discovery/trending'
  const secret = password('admin')
  const admin = await checked<Login>(await request.post('/api/v1/auth/login', { data: { username: 'mediaflow-admin', password: secret } }))
  const headers = bearer(admin.accessToken)
  expect((await request.get(`${monitorPath}?minutes=3`, { headers })).status()).toBe(400)
  await request.get(route)
  await expect.poll(async () => {
    await Promise.all(Array.from({ length: 5 }, () => request.get(route)))
    const data = await checked<{ summary: { apiUp?: number }; routes: { path: string; p99Seconds: number }[] }>(
      await request.get(`${monitorPath}?minutes=5`, { headers }))
    return data.summary.apiUp === 1 && data.routes.some(row => row.path === route && row.p99Seconds > 0)
  }, { timeout: 24_000, intervals: [1500, 2500] }).toBe(true)
  await loginBrowser(page, 'mediaflow-admin', secret)
  await expect(page).toHaveURL(/\/admin\/monitor$/)
  await expect(page.getByRole('heading', { name: '运行监控', exact: true })).toBeVisible()
  await page.getByLabel('统计区间').selectOption('5')
  await page.getByLabel('筛选接口').fill(route)
  await expect(page.getByRole('row').filter({ hasText: route })).toContainText('ms')
  const visitor = await browser.newPage({ baseURL })
  try {
    await loginBrowser(visitor, 'viewer', password('viewer'), '/login?redirect_url=%2Fadmin%2Fmonitor')
    await expect(visitor).toHaveURL(/\/$/)
    await expect(visitor.getByRole('heading', { name: '运行监控', exact: true })).toHaveCount(0)
  } finally {
    await visitor.close()
  }
})

test('Prometheus loss makes monitoring unavailable and leaves account and Feed reads available @monitor-fault', async ({ request }) => {
  test.setTimeout(45_000)
  const admin = await checked<Login>(await request.post('/api/v1/auth/login', {
    data: { username: 'mediaflow-admin', password: password('admin') },
  }))
  const headers = bearer(admin.accessToken)
  const container = 'mediaflow-release-test-prometheus-1'
  const docker = (...args: string[]) => execFileSync('docker', args, { timeout: 20_000, windowsHide: true })
  expect((await request.get(monitorPath, { headers })).status()).toBe(200)
  docker('stop', '--time', '2', container)
  try {
    const unavailable = await request.get(monitorPath, { headers })
    expect(unavailable.status()).toBe(503)
    expect(await unavailable.json()).toMatchObject({ code: 'monitor_unavailable' })
    expect((await request.get(mePath, { headers })).status()).toBe(200)
    expect((await request.get('/api/v1/feed')).status()).toBe(200)
  } finally {
    docker('start', container)
  }
  await expect.poll(async () => (await request.get(monitorPath, { headers })).status(), { timeout: 15_000 }).toBe(200)
})
