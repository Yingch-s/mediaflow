import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { FeedPage, PlaybackLink } from '../src/api'
import { checked, publishFixture } from './feed-fixtures'
import { admin, adminWorkPath, moderationAccount, moderationAdmin, publishedPhoto, reportPath, resolutionPath } from './moderation-fixtures'
import { album, publishedWork, type Gallery } from './photo-fixtures'
import { fixture } from './settings'

const feed = '/api/v1/feed/'
type Report = { id: string; workId: string; state: string; reason: string; resolutionNote: string }
type RecordPage<T> = { items: T[]; total: number; hasNext: boolean }

test('report decisions are idempotent, pin the publication, and immediately hide a removed video', async ({ request }) => {
  const [owner, reporter, reviewer] = await Promise.all([moderationAccount(request), moderationAccount(request), moderationAdmin(request)])
  const title = 'moderation_video_' + randomUUID().slice(0, 8)
  const { videoId } = await publishFixture(request, owner.headers, title, fixture('preview.mp4'))
  const target = reportPath(videoId)
  const reports = admin + '/moderation/reports'
  const history = admin + '/moderation/actions'
  const post = (reason: string) => request.post(target, { headers: reporter.headers, data: { reason } })
  const decision = (id: string, action: string, note: string) =>
    request.post(resolutionPath(id), { headers: reviewer.headers, data: { action, note } })
  try {
    expect((await request.post(target, { data: { reason: 'Test' } })).status()).toBe(401)
    expect((await request.get(reports, { headers: reporter.headers })).status()).toBe(403)
    expect((await request.get(adminWorkPath(videoId) + '/preview', { headers: reporter.headers })).status()).toBe(403)
    expect((await request.post(target, { data: { reason: 'Own post' }, headers: owner.headers })).status()).toBe(400)
    expect((await post(' ')).status()).toBe(400)
    const calls = await Promise.all(Array.from({ length: 4 }, () => post('Initial report')))
    expect(calls.map(call => call.status())).toEqual([202, 202, 202, 202])
    const receipts = await Promise.all(calls.map(call => call.json() as Promise<{ id: string }>))
    const old = receipts[0].id
    expect(new Set(receipts.map(item => item.id)).size).toBe(1)
    await checked(await request.delete(publishedWork(videoId), { headers: owner.headers }))
    await checked(await request.put(publishedWork(videoId), { headers: owner.headers }))
    expect((await decision(old, 'TAKE_DOWN', 'Old publication')).status()).toBe(409)
    expect((await checked<Report>(await decision(old, 'DISMISS', 'Old publication'))).state).toBe('DISMISSED')
    const fresh = await checked<{ id: string }>(await post('Current publication'))
    expect(fresh.id).not.toBe(old)
    const signed = await checked<PlaybackLink>(await request.get(feed + videoId + '/playback'))
    expect((await request.get(feed + videoId)).status()).toBe(200)
    const results = await Promise.all([decision(fresh.id, 'TAKE_DOWN', 'Review granted'), decision(fresh.id, 'TAKE_DOWN', 'Review granted')])
    for (const result of results) expect(await checked<Report>(result)).toMatchObject({ state: 'TAKEN_DOWN', resolutionNote: 'Review granted' })
    expect((await decision(fresh.id, 'DISMISS', 'Stale decision')).status()).toBe(409)
    const scopedHistory = await checked<RecordPage<{ action: string }>>(await request.get(history, {
      params: { targetType: 'WORK', targetId: videoId }, headers: reviewer.headers,
    }))
    expect(scopedHistory.items.map(item => item.action)).toEqual(['WORK_REMOVED', 'REPORT_DISMISSED'])
    for (const path of [feed + videoId, feed + videoId + '/playback', feed + videoId + '/comments',
      feed + videoId + '/hls/cover.jpg', '/api/v1/feed?startAt=' + videoId]) {
      expect((await request.get(path)).status(), path).toBe(404)
    }
    expect((await request.get(signed.playbackUrl, { headers: { Range: 'bytes=0-63' } })).status()).toBe(206)
    const search = await checked<{ videos: { videoId: string }[] }>(await request.get('/api/v1/discovery/search', { params: { q: title } }))
    expect(search.videos.some(item => item.videoId === videoId)).toBe(false)
    expect((await request.put(publishedWork(videoId), { headers: owner.headers })).status()).toBe(409)
    const room = adminWorkPath(videoId)
    const restore = { action: 'RESTORE', note: 'Restored as draft', revision: 1 }
    expect((await request.post(room + '/moderation', { data: { ...restore, revision: 0 }, headers: reviewer.headers })).status()).toBe(409)
    expect(await checked(await request.post(room + '/moderation', { data: restore, headers: reviewer.headers })))
      .toMatchObject({ removedAt: null, publishedAt: null, revision: 2 })
    await checked(await request.put(publishedWork(videoId), { headers: owner.headers }))
    expect((await request.get(feed + videoId)).status()).toBe(200)
  } finally {
    await checked(await request.delete(publishedWork(videoId), { headers: owner.headers }))
  }
})

test('account suspension revokes live sessions, hides photos and records a reversible audit', async ({ request }) => {
  const [owner, reviewer] = await Promise.all([moderationAccount(request), moderationAdmin(request)])
  const title = 'moderation_photo_' + randomUUID().slice(0, 8)
  const work = await publishedPhoto(request, owner.headers, title)
  const path = admin + '/users/' + owner.id + '/moderation'
  const choice = (action: string, revision: number, note: string) =>
    request.post(path, { headers: reviewer.headers, data: { action, revision, note } })
  let active = owner.headers
  try {
    expect((await request.get(album(work))).status()).toBe(200)
    expect((await request.get(admin + '/users', { headers: owner.headers })).status()).toBe(403)
    const query = await checked<RecordPage<{ id: string }>>(await request.get(admin + '/users', {
      params: { query: owner.credentials.username, size: 1 }, headers: reviewer.headers,
    }))
    expect(query).toMatchObject({ total: 1, hasNext: false, items: [{ id: owner.id }] })
    expect(await checked(await choice('SUSPEND', 0, 'Account test'))).toMatchObject({ id: owner.id, revision: 1 })
    expect(await checked(await choice('SUSPEND', 0, 'Account test'))).toMatchObject({ id: owner.id, revision: 1 })
    expect((await request.get('/api/v1/me/profile', { headers: owner.headers })).status()).toBe(401)
    expect((await request.post('/api/v1/auth/login', { data: owner.credentials })).status()).toBe(401)
    for (const target of [feed + work, album(work), album(work) + '/1', '/api/v1/authors/' + owner.credentials.username]) {
      expect((await request.get(target)).status(), target).toBe(404)
    }
    const list = await checked<FeedPage>(await request.get('/api/v1/feed', { params: { limit: 50 } }))
    expect(list.items.some(item => item.videoId === work)).toBe(false)
    const review = await checked<{ gallery: Gallery }>(await request.get(adminWorkPath(work) + '/preview', { headers: reviewer.headers }))
    expect((await request.get(review.gallery.images[0].url)).status()).toBe(200)
    expect(await checked(await choice('RESTORE', 1, 'Account restored'))).toMatchObject({ suspendedAt: null, revision: 2 })
    expect((await request.get(album(work))).status()).toBe(200)
    expect((await request.get('/api/v1/me/profile', { headers: owner.headers })).status()).toBe(401)
    const login = await checked<{ accessToken: string }>(await request.post('/api/v1/auth/login', { data: owner.credentials }))
    active = { Authorization: 'Bearer ' + login.accessToken }
    const logs = await checked<RecordPage<{ action: string }>>(await request.get(admin + '/moderation/actions', {
      params: { targetType: 'ACCOUNT', targetId: owner.id }, headers: reviewer.headers,
    }))
    expect(logs.items.map(item => item.action)).toEqual(['ACCOUNT_RESTORED', 'ACCOUNT_SUSPENDED'])
  } finally {
    if ((await request.get('/api/v1/me/profile', { headers: active })).ok()) await checked(await request.delete(publishedWork(work), { headers: active }))
  }
})

test('mobile album reports reach Vibely moderation and an administrator can review and remove the work', async ({ page, request, browser, baseURL }) => {
  const [owner, reporter, reviewer] = await Promise.all([moderationAccount(request), moderationAccount(request), moderationAdmin(request)])
  const title = '图文举报 ' + randomUUID().slice(0, 8)
  const id = await publishedPhoto(request, owner.headers, title)
  const staff = await browser.newPage({ baseURL, viewport: { width: 1440, height: 920 } })
  const signIn = async (target: Page, credentials: typeof owner.credentials, redirect: string) => {
    await target.goto('/login?' + new URLSearchParams({ redirect_url: redirect }))
    await target.getByLabel('账号', { exact: true }).fill(credentials.username)
    await target.getByLabel('密码', { exact: true }).fill(credentials.password)
    await target.getByRole('button', { name: '登录', exact: true }).click()
  }
  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await signIn(page, reporter.credentials, '/watch/' + id)
    await expect(page).toHaveURL(new RegExp('/watch/' + id + '$'))
    await page.getByRole('button', { name: '举报作品', exact: true }).click()
    await page.getByRole('dialog', { name: '举报', exact: true }).getByRole('button', { name: '其他', exact: true }).click()
    await page.getByRole('button', { name: '提交', exact: true }).click()
    await expect(page.getByRole('heading', { name: '感谢你的举报' })).toBeVisible()
    await page.getByRole('button', { name: '已完成', exact: true }).click()
    await signIn(staff, reviewer.credentials, '/admin/moderation')
    await expect(staff).toHaveURL(/\/admin\/moderation$/)
    const report = staff.getByRole('listitem').filter({ hasText: title })
    await expect(report).toContainText(reporter.credentials.username)
    await report.getByRole('link', { name: title }).click()
    await expect(staff.getByRole('img', { name: title + ' · 第 1 张图' })).toBeVisible()
    await staff.getByRole('link', { name: '内容审核', exact: true }).click()
    await report.getByRole('button', { name: '下架作品', exact: true }).click()
    const dialog = staff.getByRole('dialog', { name: '下架作品' })
    const note = '浏览器验收下架 ' + title
    await dialog.getByLabel('操作说明').fill(note)
    await dialog.getByRole('button', { name: '确认', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect((await request.get(album(id))).status()).toBe(404)
    await staff.getByRole('button', { name: '操作记录', exact: true }).click()
    const entry = staff.getByRole('listitem').filter({ hasText: note })
    await expect(entry.getByRole('link', { name: '查看作品' })).toHaveAttribute('href', '/admin/posts/' + id)
  } finally {
    await staff.close()
    await checked(await request.delete(publishedWork(id), { headers: owner.headers }))
  }
})

test('Vibely user management can suspend and restore a searched account', async ({ page, request }) => {
  const [target, reviewer] = await Promise.all([moderationAccount(request), moderationAdmin(request)])
  const username = target.credentials.username
  try {
    await page.goto('/admin/users')
    await expect(page).toHaveURL(/\/login\?/)
    await page.getByLabel('账号', { exact: true }).fill(reviewer.credentials.username)
    await page.getByLabel('密码', { exact: true }).fill(reviewer.credentials.password)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/users$/)
    await page.getByLabel('搜索账号').fill(username)
    await page.getByRole('button', { name: '搜索', exact: true }).click()
    const row = page.getByRole('row').filter({ hasText: '@' + username })
    await row.getByRole('button', { name: '停用账号', exact: true }).click()
    let dialog = page.getByRole('dialog', { name: '停用账号' })
    await dialog.getByLabel('操作说明').fill('后台表格停用')
    await dialog.getByRole('button', { name: '确认', exact: true }).click()
    await expect(row).toContainText('已停用')
    await page.getByRole('link', { name: '已停用账号', exact: true }).click()
    await row.getByRole('button', { name: '恢复账号', exact: true }).click()
    dialog = page.getByRole('dialog', { name: '恢复账号' })
    await dialog.getByLabel('操作说明').fill('后台表格恢复')
    await dialog.getByRole('button', { name: '确认', exact: true }).click()
    await expect(row).toHaveCount(0)
    const logs = await checked<RecordPage<{ note: string }>>(await request.get(admin + '/moderation/actions', {
      params: { targetType: 'ACCOUNT', targetId: target.id }, headers: reviewer.headers,
    }))
    expect(logs.items.map(row => row.note)).toEqual(['后台表格恢复', '后台表格停用'])
  } finally {
    const list = await checked<RecordPage<{ suspendedAt: string | null; revision: number }>>(await request.get(admin + '/users', {
      params: { query: username }, headers: reviewer.headers,
    }))
    const record = list.items[0]
    if (record?.suspendedAt) await checked(await request.post(admin + '/users/' + target.id + '/moderation', {
      headers: reviewer.headers, data: { action: 'RESTORE', revision: record.revision, note: 'Restore synthetic browser test account' },
    }))
  }
})
