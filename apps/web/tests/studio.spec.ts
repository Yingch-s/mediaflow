import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { fixture, minioOrigin, password } from './settings'

const putToMinio = (url: URL) => url.origin === minioOrigin

async function signIn(page: Page, user: 'creator' | 'viewer' = 'creator') {
  await page.goto('/studio/upload')
  await page.getByLabel('账号').fill(user)
  await page.getByLabel('密码', { exact: true }).fill(password(user))
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: '上传视频', exact: true })).toBeVisible()
}

async function selectUpload(page: Page, title: string) {
  await page.getByLabel('作品标题').fill(title)
  await page.getByLabel('选择 MP4 文件').setInputFiles(fixture('preview.mp4'))
}

async function authenticate(request: APIRequestContext, user: 'creator' | 'viewer') {
  const response = await request.post('/api/v1/auth/login', { data: { username: user, password: password(user) } })
  expect(response.ok()).toBeTruthy()
  const { accessToken } = await response.json()
  return { Authorization: `Bearer ${accessToken}` }
}

test('sign-in, validation, preview, observable progress, direct PUT and persistent status', async ({ page }) => {
  await page.goto('/login')
  await page.getByLabel('账号').fill('creator')
  await page.getByLabel('密码', { exact: true }).fill('incorrect')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('账号或密码不正确。')
  await signIn(page)
  await page.getByLabel('选择 MP4 文件').setInputFiles({
    name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('invalid'),
  })
  await expect(page.getByRole('alert')).toHaveText('请选择 MP4 文件。')
  const title = `Preview and direct PUT ${randomUUID()}`
  await selectUpload(page, title)
  const preview = page.getByLabel('本地视频预览')
  await expect.poll(() => preview.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThan(0)
  let release!: () => void
  const hold = new Promise<void>((resolve) => { release = resolve })
  await page.route(putToMinio, async (route) => {
    if (route.request().method() === 'PUT') await hold
    await route.continue()
  })
  const upload = page.waitForRequest((request) => request.method() === 'PUT' && putToMinio(new URL(request.url())))
  await page.getByRole('button', { name: '开始上传' }).click()
  try {
    await expect(page.getByRole('progressbar')).toBeVisible()
    await expect(page.getByTestId('upload-progress')).toHaveAttribute('data-stage', 'transferring')
  } finally {
    release()
  }
  expect((await upload).headers()['authorization']).toBeUndefined()
  await expect(page.getByRole('status')).toHaveText('已确认上传')
  await page.getByRole('link', { name: '查看我的作品' }).click()
  await page.reload()
  const row = page.getByRole('row').filter({ hasText: title })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('已确认上传')
})

test('cursor pagination and ownership across login sessions', async ({ page, request }) => {
  const creator = await authenticate(request, 'creator')
  const viewer = await authenticate(request, 'viewer')
  const titles = Array.from({ length: 22 }, (_, index) => `Paged work ${index} ${randomUUID()}`)
  for (const title of titles) {
    const result = await request.post('/api/v1/videos', {
      headers: { ...creator, 'Idempotency-Key': randomUUID() }, data: { title },
    })
    expect(result.status()).toBe(201)
  }
  const invalid = await request.get('/api/v1/videos?limit=51', { headers: creator })
  const malformed = await request.get('/api/v1/videos?cursor=bad', { headers: creator })
  expect(invalid.status()).toBe(400)
  expect(malformed.status()).toBe(400)

  await signIn(page)
  await page.getByRole('link', { name: '我的作品', exact: true }).click()
  const rows = page.locator('tbody tr')
  await expect(rows).toHaveCount(20)
  await expect(rows.first()).toContainText(titles.at(-1)!)
  await page.getByRole('button', { name: '加载更多' }).click()
  await expect(rows.filter({ hasText: titles[0] })).toHaveCount(1)
  for (const title of titles) await expect(rows.filter({ hasText: title })).toHaveCount(1)
  await page.getByRole('button', { name: '账号菜单' }).click()
  await page.getByRole('menuitem', { name: '退出登录' }).click()
  await signIn(page, 'viewer')
  await page.getByRole('link', { name: '我的作品', exact: true }).click()
  const mine = await request.get('/api/v1/videos', { headers: viewer })
  expect((await mine.json()).items.every((video: { title: string }) => !titles.includes(video.title))).toBeTruthy()
  await expect(page.getByText(titles.at(-1)!, { exact: true })).toHaveCount(0)

  await page.route('**/api/v1/videos?*', (route) => route.fulfill({
    status: 401, json: { code: 'unauthorized' },
  }))
  await page.reload()
  await expect(page.getByRole('heading', { name: '登录工作台' })).toBeVisible()
})

test('interrupted upload resumes from the same pending work after a fresh session', async ({ page, browser }) => {
  const title = `Resumable work ${randomUUID()}`
  await signIn(page)
  await selectUpload(page, title)
  await page.route(putToMinio, (route) => route.request().method() === 'PUT' ? route.abort('failed') : route.continue())
  const register = page.waitForResponse((response) => response.url().endsWith('/api/v1/videos') && response.status() === 201)
  await page.getByRole('button', { name: '开始上传' }).click()
  const pending = await (await register).json()
  await expect(page.getByRole('alert')).toContainText('文件传输中断')

  const fresh = await browser.newContext({ baseURL: new URL(page.url()).origin })
  try {
    const next = await fresh.newPage()
    await signIn(next)
    await next.getByRole('link', { name: '我的作品', exact: true }).click()
    const row = next.getByRole('row').filter({ hasText: title })
    await expect(row).toContainText('待上传')
    await row.getByRole('link', { name: '继续上传' }).click()
    await expect(next).toHaveURL(new RegExp(pending.videoId))
    await expect(next.getByLabel('作品标题')).toHaveValue(title)
    await next.getByLabel('选择 MP4 文件').setInputFiles(fixture('preview.mp4'))
    await next.getByRole('button', { name: '开始上传' }).click()
    await expect(next.getByRole('status')).toHaveText('已确认上传')
    await next.getByRole('link', { name: '查看我的作品' }).click()
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('已确认上传')
  } finally {
    await fresh.close()
  }
})

test('temporary confirmation failure retries only confirmation', async ({ page }) => {
  await signIn(page)
  await selectUpload(page, `Confirmation retry ${randomUUID()}`)
  let uploads = 0
  page.on('request', (request) => {
    if (request.method() === 'PUT' && putToMinio(new URL(request.url()))) uploads++
  })
  await page.route('**/api/v1/uploads/*/complete', (route) => route.fulfill({
    status: 503, json: { code: 'storage_unavailable' },
  }), { times: 1 })
  await page.getByRole('button', { name: '开始上传' }).click()
  await expect(page.getByRole('alert')).toContainText('重试确认')
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.getByRole('status')).toHaveText('已确认上传')
  expect(uploads).toBe(1)
})

test('a truly expired signed PUT creates a new session for the same video @short-ttl', async ({ page }) => {
  await signIn(page)
  const title = `Expired link ${randomUUID()}`
  await selectUpload(page, title)
  let uploads = 0
  await page.route(putToMinio, async (route) => {
    if (route.request().method() === 'PUT' && ++uploads === 1) {
      const query = new URL(route.request().url()).searchParams
      const duration = Number(query.get('X-Amz-Expires'))
      expect(duration).toBeLessThanOrEqual(5)
      await new Promise((resolve) => setTimeout(resolve, 6000))
    }
    await route.continue()
  })
  const expiredResponse = page.waitForResponse((response) => response.request().method() === 'PUT'
    && putToMinio(new URL(response.url())))
  await page.getByRole('button', { name: '开始上传' }).click()
  expect((await expiredResponse).status()).toBe(403)
  await expect(page.getByRole('alert')).toContainText('直传失败')
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.getByRole('status')).toHaveText('已确认上传')
  expect(uploads).toBe(2)
  await page.getByRole('link', { name: '查看我的作品' }).click()
  await expect(page.getByRole('row').filter({ hasText: title })).toHaveCount(1)
})
