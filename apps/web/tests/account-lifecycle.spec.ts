import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { CreatedComment, Login } from '../src/api'
import { checked } from './feed-fixtures'
import { admin, moderationAccount, moderationAdmin, publishedPhoto } from './moderation-fixtures'
import { album, newPhotoDraft, photoGrant, photoInputs, publishedWork } from './photo-fixtures'

const base = '/api/v1'
const auth = base + '/auth'
const me = base + '/me'
const adminAppeals = admin + '/ban-appeals'
const submitAppeal = auth + '/account-appeals'
type Credentials = { username: string; password: string }
type Receipt = { id: string; state: string; decisionNote?: string }
type AccountData = { profile: { username: string }; handles: string[]; works: { id: string }[]; sentMessages: { content: string }[] }

async function enterCredentials(page: Page, credentials: Credentials) {
  await page.getByLabel('账号', { exact: true }).fill(credentials.username)
  await page.getByLabel('密码', { exact: true }).fill(credentials.password)
}

test('settings exports scoped data, deactivates all sessions, and restores the same public work', async ({ page, request }) => {
  const [owner, peer] = await Promise.all([moderationAccount(request), moderationAccount(request)])
  const work = await publishedPhoto(request, owner.headers, 'Account recovery ' + randomUUID())
  const other = await publishedPhoto(request, peer.headers, 'Separate work ' + randomUUID())
  const chat = base + '/chat/conversations'
  const { id } = await checked<{ id: number }>(await request.post(chat + '/direct/' + peer.id, { headers: owner.headers }))
  const thread = chat + '/' + id
  const send = (headers: Record<string, string>, content: string) => request.post(thread + '/messages',
    { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: { content } })
  const outgoing = 'Outgoing ' + randomUUID()
  const incoming = 'Incoming ' + randomUUID()
  let current = owner.headers
  try {
    expect((await send(owner.headers, outgoing)).status()).toBe(201)
    expect((await request.post(thread + '/accept', { headers: peer.headers })).status()).toBe(204)
    expect((await send(peer.headers, incoming)).status()).toBe(201)
    expect((await request.get(me + '/data-export')).status()).toBe(401)
    const raw = await request.get(me + '/data-export', { headers: owner.headers })
    expect(raw.headers()['cache-control']).toContain('no-store')
    expect(raw.headers()['content-disposition']).toContain('attachment')
    expect(await checked<AccountData>(raw)).toMatchObject({ handles: [owner.credentials.username], works: [{ id: work }] })

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/login?redirect_url=%2Fsettings')
    await enterCredentials(page, owner.credentials)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page).toHaveURL(/\/settings$/)
    const downloadEvent = page.waitForEvent('download')
    await page.getByRole('button', { name: '下载账号数据' }).click()
    const download = await downloadEvent
    expect(download.suggestedFilename()).toBe('mediaflow-account.json')
    const file = await download.createReadStream()
    const chunks: Buffer[] = []
    for await (const chunk of file) chunks.push(Buffer.from(chunk))
    const serialized = Buffer.concat(chunks).toString('utf8')
    const data = JSON.parse(serialized) as AccountData
    expect(data.profile.username).toBe(owner.credentials.username)
    expect(data.works.map(item => item.id)).toEqual([work])
    expect(data.sentMessages.map(item => item.content)).toEqual([outgoing])
    for (const hidden of [incoming, other, 'passwordHash', 'accessToken', 'sourceKey', 'uploadUrl']) {
      expect(serialized).not.toContain(hidden)
    }

    await page.getByRole('button', { name: '暂时停用账号' }).click()
    const dialog = page.getByRole('dialog', { name: '暂时停用账号' })
    await dialog.getByLabel('当前账号密码').fill('wrong')
    await dialog.getByRole('button', { name: '确认停用' }).click()
    await expect(dialog.getByRole('alert')).toHaveText('当前密码不正确。')
    await dialog.getByLabel('当前账号密码').fill(owner.credentials.password)
    await dialog.getByRole('button', { name: '确认停用' }).click()
    await expect(page).toHaveURL(/\/login\?status=deactivated$/)
    expect((await request.get(me + '/profile', { headers: owner.headers })).status()).toBe(401)
    expect((await request.get(album(work))).status()).toBe(404)
    expect((await request.get(base + '/authors/' + owner.credentials.username)).status()).toBe(404)

    await enterCredentials(page, owner.credentials)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await page.getByRole('button', { name: '恢复账号并登录' }).click()
    await expect(page).toHaveURL(/\/vibelystudio\/posts$/)
    const session = await checked<Login>(await request.post(auth + '/login', { data: owner.credentials }))
    current = { Authorization: 'Bearer ' + session.accessToken }
    expect((await request.get(album(work))).status()).toBe(200)
    expect((await request.get(me + '/profile', { headers: owner.headers })).status()).toBe(401)
  } finally {
    await request.delete(publishedWork(work), { headers: current })
    await request.delete(publishedWork(other), { headers: peer.headers })
  }
})

test('guest appeals and admin review work through their pages and preserve an audit trail', async ({ page, browser, request }) => {
  const [owner, reviewer] = await Promise.all([moderationAccount(request), moderationAdmin(request)])
  const moderation = admin + '/users/' + owner.id + '/moderation'
  const explanation = '请复核这次停用 ' + randomUUID()
  const note = '审核通过，恢复测试账号'
  await checked(await request.post(moderation, { headers: reviewer.headers, data: { action: 'SUSPEND', revision: 0, note: '审核测试' } }))
  expect((await request.get(adminAppeals)).status()).toBe(401)
  expect((await request.post(submitAppeal, { data: { ...owner.credentials, password: 'wrong', explanation } })).status()).toBe(401)
  await page.goto('/')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  const login = page.getByRole('dialog', { name: '登录工作台' })
  await login.getByLabel('账号', { exact: true }).fill(owner.credentials.username)
  await login.getByLabel('密码', { exact: true }).fill(owner.credentials.password)
  await login.getByRole('button', { name: '登录', exact: true }).click()
  await expect(login.getByRole('alert')).toContainText('管理员停用')
  await login.getByRole('link', { name: '账号申诉', exact: true }).click()
  await expect(page).toHaveURL(/\/account\/appeal$/)
  await expect(login).toBeHidden()
  await enterCredentials(page, owner.credentials)
  await page.getByLabel('申诉说明').fill(explanation)
  await page.getByRole('button', { name: '提交申诉' }).click()
  await expect(page.getByRole('status')).toContainText('待处理')
  const stored = await checked<Receipt>(await request.post(submitAppeal, { data: { ...owner.credentials, explanation } }))
  await expect(page.getByRole('status')).toContainText(stored.id)

  const context = await browser.newContext()
  try {
    const review = await context.newPage()
    await review.goto(new URL('/admin/ban-appeals', page.url()).href)
    await enterCredentials(review, reviewer.credentials)
    await review.getByRole('button', { name: '登录', exact: true }).click()
    await expect(review).toHaveURL(/\/admin\/ban-appeals$/)
    const record = review.getByRole('article', { name: '@' + owner.credentials.username })
    await expect(record).toContainText(explanation)
    await record.getByRole('button', { name: '批准', exact: true }).click()
    const dialog = review.getByRole('dialog', { name: '批准账号申诉' })
    await dialog.getByLabel('操作说明').fill(note)
    await dialog.getByRole('button', { name: '确认', exact: true }).click()
    await expect(dialog).toBeHidden()
    await review.getByLabel('审核状态').selectOption('APPROVED')
    await expect(record).toContainText(note)
    await record.getByRole('link', { name: '操作记录' }).click()
    await expect(review.getByText('批准账号申诉', { exact: true })).toBeVisible()
  } finally {
    await context.close()
  }
  await page.getByRole('button', { name: '查询申诉' }).click()
  await expect(page.getByRole('status')).toContainText(note)
  await page.getByRole('link', { name: '返回登录' }).click()
  await expect(page.getByRole('heading', { name: '登录工作台' })).toBeVisible()
  await enterCredentials(page, owner.credentials)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/vibelystudio\/posts$/)
  const active = await checked<Login>(await request.post(auth + '/login', { data: owner.credentials }))
  expect((await request.get(adminAppeals, { headers: { Authorization: 'Bearer ' + active.accessToken } })).status()).toBe(403)
  expect((await request.post(submitAppeal, { data: { ...owner.credentials, explanation } })).status()).toBe(409)
  await checked(await request.post(moderation, { headers: reviewer.headers, data: { action: 'SUSPEND', revision: 2, note: '第二次停用' } }))
  expect((await request.post(submitAppeal + '/status', { data: owner.credentials })).status()).toBe(404)
  const fresh = await checked<Receipt>(await request.post(submitAppeal, { data: { ...owner.credentials, explanation } }))
  expect(fresh.id).not.toBe(stored.id)
  const decide = (state: string, decisionNote: string) => request.post(adminAppeals + '/' + fresh.id + '/decision',
    { headers: reviewer.headers, data: { state, note: decisionNote } })
  expect(await checked<Receipt>(await decide('REJECTED', '驳回测试'))).toMatchObject({ state: 'REJECTED' })
  expect((await decide('APPROVED', '已结束的申诉')).status()).toBe(409)
  expect((await request.post(auth + '/login', { data: owner.credentials })).status()).toBe(401)
})

test('permanent deletion erases aliases and contributions while retaining other users replies', async ({ request, page }) => {
  const [owner, peer] = await Promise.all([moderationAccount(request), moderationAccount(request)])
  const username = 'away_' + randomUUID().slice(0, 8)
  const credentials = { ...owner.credentials, username }
  await checked(await request.put(me + '/profile', { headers: owner.headers, data: { username, displayName: username } }))
  const work = await publishedPhoto(request, owner.headers, 'Deleted owner ' + randomUUID())
  const other = await publishedPhoto(request, peer.headers, 'Kept owner ' + randomUUID())
  const root = base + '/feed/' + other
  try {
    const parent = await checked<CreatedComment>(await request.post(root + '/comments', {
      headers: { ...owner.headers, 'Idempotency-Key': randomUUID() }, data: { content: 'removed parent' },
    }))
    await checked(await request.post(root + '/comments', {
      headers: { ...peer.headers, 'Idempotency-Key': randomUUID() }, data: { parentId: parent.comment.id, content: 'retained reply' },
    }))
    await checked(await request.put(root + '/likes', { headers: owner.headers }))
    expect(await checked(await request.get(root))).toMatchObject({ likeCount: 1, commentCount: 2 })
    expect((await request.delete(me + '/account', { headers: owner.headers, data: { password: credentials.password, confirmation: 'wrong' } })).status()).toBe(400)
    await page.goto('/login?redirect_url=%2Fsettings')
    await enterCredentials(page, credentials)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await page.getByRole('button', { name: '永久删除账号' }).click()
    const dialog = page.getByRole('dialog', { name: '永久删除账号' })
    await dialog.getByLabel('当前账号密码').fill(credentials.password)
    await dialog.getByLabel('输入 DELETE 确认删除').fill('DELETE')
    await dialog.getByRole('button', { name: '确认删除' }).click()
    await expect(page).toHaveURL(/\/login\?status=deleted$/)
    expect((await request.get(me + '/profile', { headers: owner.headers })).status()).toBe(401)
    expect((await request.get(album(work))).status()).toBe(404)
    expect(await checked(await request.get(root))).toMatchObject({ likeCount: 0, commentCount: 1 })
    const replies = await checked<{ items: { content: string }[] }>(await request.get(root + '/comments', {
      params: { parentId: parent.comment.id },
    }))
    expect(replies.items.map(item => item.content)).toEqual(['retained reply'])
    expect((await request.post(auth + '/reactivate-account', { data: credentials })).status()).toBe(401)
    for (const handle of [username, owner.credentials.username]) {
      expect((await request.get(base + '/authors/' + handle)).status()).toBe(404)
      expect((await request.post(auth + '/register', { data: { ...credentials, username: handle } })).status()).toBe(409)
    }
  } finally {
    await request.delete(publishedWork(other), { headers: peer.headers })
  }
})

test('purge removes every stored photo version after signature expiry @account-purge', async ({ request }, testInfo) => {
  test.skip(process.env.MEDIAFLOW_TEST_ACCOUNT_PURGE !== '1', 'Requires the isolated stack with short signature lifetimes.')
  test.setTimeout(90_000)
  const owner = await moderationAccount(request)
  const [image] = photoInputs()
  const { videoId } = await newPhotoDraft(request, owner.headers, 'Versioned purge fixture', [image])
  const grant = await photoGrant(request, owner.headers, videoId, 1)
  const versions: string[] = []
  for (let n = 0; n < 2; n++) {
    const upload = await request.put(grant.uploadUrl, { headers: grant.headers, data: image.bytes })
    expect(upload.status()).toBe(200)
    versions.push(upload.headers()['x-amz-version-id'])
  }
  expect(versions.every(Boolean)).toBe(true)
  expect(new Set(versions).size).toBe(2)
  const inspection = '/data/mediaflow-source/photos/' + videoId
  const present = () => execFileSync('docker', ['exec', 'mediaflow-release-test-minio-1', 'sh', '-c',
    'if [ -d "$1" ]; then find "$1" -name xl.meta -print; fi', 'sh', inspection], { encoding: 'utf8' }).trim().length > 0
  expect(present()).toBe(true)
  const outage = process.env.MEDIAFLOW_TEST_ACCOUNT_PURGE_OUTAGE === '1'
  let stopped = false
  let recoveredAt: number | null = null
  let deletedAt = 0
  try {
    if (outage) {
      execFileSync('docker', ['stop', '--time', '3', 'mediaflow-release-test-minio-1'])
      stopped = true
    }
    expect((await request.delete(me + '/account', { headers: owner.headers, data: {
      password: owner.credentials.password, confirmation: 'DELETE',
    } })).status()).toBe(204)
    deletedAt = performance.now()
    if (outage) {
      await expect.poll(() => {
        const logs = execFileSync('docker', ['logs', '--since', '90s', 'mediaflow-release-test-api-1'], { encoding: 'utf8' })
        return logs.includes('Account media cleanup will retry for work ' + videoId)
      }, { timeout: 48_000, intervals: [1000] }).toBe(true)
    } else {
      expect(present()).toBe(true)
    }
  } finally {
    if (stopped) {
      execFileSync('docker', ['start', 'mediaflow-release-test-minio-1'])
      await expect.poll(() => execFileSync('docker', ['inspect', '--format', '{{.State.Health.Status}}',
        'mediaflow-release-test-minio-1'], { encoding: 'utf8' }).trim(), { timeout: 25_000 }).toBe('healthy')
      recoveredAt = performance.now()
    }
  }
  await expect.poll(present, { timeout: 25_000, intervals: [500, 1000] }).toBe(false)
  const elapsed = performance.now()
  expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(grant.expiresAt))
  expect(videoId).toMatch(/^[0-9a-f-]{36}$/)
  await expect.poll(() => execFileSync('docker', ['exec', '-i', 'mediaflow-release-test-mysql-1', 'sh', '-c',
    'export MYSQL_PWD="$MYSQL_PASSWORD"; exec mysql -u "$MYSQL_USER" mediaflow -Ns'], {
    encoding: 'utf8', input: "SELECT COUNT(*) FROM account_media_purge WHERE work_id='" + videoId + "';\n",
  }).trim()).toBe('0')
  const result = { versions: versions.length, deletionToPurgeMs: Math.round(elapsed - deletedAt),
    recoveryToPurgeMs: recoveredAt === null ? null : Math.round(elapsed - recoveredAt), retryObserved: outage }
  await testInfo.attach('purge-metrics', { body: JSON.stringify(result), contentType: 'application/json' })
  console.log('physical purge ' + JSON.stringify(result))
})
