import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { AccountProfile, CreatedComment, FeedPage, Login } from '../src/api'
import { checked, publishFixture } from './feed-fixtures'
import { fixture } from './settings'

const base = '/api/v1'
const chat = `${base}/chat`
const activity = `${base}/notifications`
const secret = 'MediaFlow social test 1!'
type Actor = Awaited<ReturnType<typeof account>>
type Notice = { id: number; type: string; preview?: string; read: boolean; actor: { id: string }; videoPublicId?: string }
type Thread = { id: number; unreadCount: number; pinned: boolean; muted: boolean; messageRequest: boolean; canSendMessage: boolean }
type Message = { id: number; senderId: string; content: string; mine: boolean }
type List<T> = { items: T[]; nextCursor: number | null }

async function account(request: APIRequestContext) {
  const username = `social_${randomUUID().slice(0, 10)}`
  const login = await checked<Login>(await request.post(`${base}/auth/register`, {
    data: { username, password: secret, displayName: username },
  }))
  const headers = { Authorization: `Bearer ${login.accessToken}` }
  const profile = await checked<AccountProfile>(await request.get(`${base}/me/profile`, { headers }))
  return { headers, profile }
}

async function loginIn(page: Page, actor: Actor, redirect: string) {
  await page.goto(`/login?${new URLSearchParams({ redirect_url: redirect })}`)
  await page.getByLabel('账号', { exact: true }).fill(actor.profile.username)
  await page.getByLabel('密码', { exact: true }).fill(secret)
  await page.getByRole('button', { name: '登录', exact: true }).click()
}

function follow(request: APIRequestContext, actor: Actor, target: Actor) {
  return request.put(`${base}/me/following/${target.profile.id}`, { headers: actor.headers }).then(checked)
}

function inbox(request: APIRequestContext, actor: Actor, filter = 'all') {
  return request.get(activity, { headers: actor.headers, params: { filter } }).then(checked<List<Notice>>)
}

function send(request: APIRequestContext, actor: Actor, id: number, content: string, key = randomUUID()) {
  return request.post(`${chat}/conversations/${id}/messages`, { headers: { ...actor.headers, 'Idempotency-Key': key }, data: { content } })
}

test('mutual following powers the private friends feed and notifications are durable and scoped', async ({ request }) => {
  const [owner, viewer, mentioned] = await Promise.all([account(request), account(request), account(request)])
  const clip = await publishFixture(request, owner.headers, `Friends clip ${randomUUID()}`, fixture('preview.mp4'))
  const root = `${base}/feed/${clip.videoId}`
  const publication = `${base}/videos/${clip.videoId}/publication`
  try {
    await follow(request, viewer, owner)
    expect((await checked<FeedPage>(await request.get(`${base}/feed/friends`, { headers: viewer.headers }))).items).toEqual([])
    await follow(request, owner, viewer)
    const friends = await checked<{ items: AccountProfile[] }>(await request.get(`${base}/me/friends`, { headers: viewer.headers }))
    expect(friends.items.map(item => item.id)).toEqual([owner.profile.id])
    expect((await request.get(`${base}/feed/friends`)).status()).toBe(401)
    expect((await checked<FeedPage>(await request.get(`${base}/feed/friends`, { headers: viewer.headers }))).items[0].videoId).toBe(clip.videoId)

    const like = async () => checked(await request.put(`${root}/likes`, { headers: viewer.headers }))
    await Promise.all([like(), like(), like()])
    const likes = (await inbox(request, owner, 'likes')).items
    expect(likes).toHaveLength(1)
    expect(likes[0]).toMatchObject({ type: 'VIDEO_LIKE', videoPublicId: clip.videoId, read: false, actor: { id: viewer.profile.id } })
    expect((await request.post(`${activity}/${likes[0].id}/read`, { headers: mentioned.headers })).status()).toBe(204)
    expect((await inbox(request, owner, 'likes')).items[0].read).toBe(false)
    expect((await request.post(`${activity}/${likes[0].id}/read`, { headers: owner.headers })).status()).toBe(204)
    expect((await inbox(request, owner, 'likes')).items[0].read).toBe(true)
    await checked(await request.delete(`${root}/likes`, { headers: viewer.headers }))
    expect((await inbox(request, owner, 'likes')).items).toEqual([])

    const text = `这是一条通知测试 @${mentioned.profile.username}`
    const draft = { headers: { ...viewer.headers, 'Idempotency-Key': randomUUID() }, data: { content: text } }
    const parent = await checked<CreatedComment>(await request.post(`${root}/comments`, draft))
    await checked(await request.post(`${root}/comments`, draft))
    expect((await inbox(request, owner, 'comments')).items).toHaveLength(1)
    expect((await inbox(request, mentioned, 'mentions')).items[0]).toMatchObject({ preview: text, type: 'MENTION' })
    await checked(await request.post(`${root}/comments`, { headers: { ...owner.headers, 'Idempotency-Key': randomUUID() },
      data: { content: '收到，谢谢。', parentId: parent.comment.id } }))
    expect((await inbox(request, viewer, 'comments')).items[0]).toMatchObject({ type: 'COMMENT_REPLY' })

    await checked(await request.put(`${base}/me/privacy`, { headers: owner.headers, data: { privateAccount: true } }))
    expect((await inbox(request, mentioned, 'mentions')).items).toEqual([])
    expect((await checked<FeedPage>(await request.get(`${base}/feed/friends`, { headers: viewer.headers }))).items[0].videoId).toBe(clip.videoId)
    expect(await follow(request, mentioned, owner)).toMatchObject({ requested: true })
    expect((await inbox(request, owner, 'followers')).items[0]).toMatchObject({ type: 'FOLLOW_REQUEST', actor: { id: mentioned.profile.id } })
    expect((await request.put(`${base}/me/follow-requests/${mentioned.profile.id}`, { headers: owner.headers })).status()).toBe(204)
    expect((await inbox(request, mentioned, 'followers')).items[0]).toMatchObject({ type: 'FOLLOW_APPROVED' })
    await expect.poll(async () => (await checked<{ items: { body: string }[] }>(await request.get(`${activity}/system`,
      { headers: owner.headers }))).items.some(item => item.body === clip.title), { timeout: 25_000 }).toBe(true)
  } finally {
    await checked(await request.delete(publication, { headers: owner.headers }))
  }
})

test('direct messages enforce participants, requests, deduplication and isolated read and delete state', async ({ request }) => {
  const [sender, recipient, outsider] = await Promise.all([account(request), account(request), account(request)])
  const open = () => request.post(`${chat}/conversations/direct/${recipient.profile.id}`, { headers: sender.headers }).then(checked<Thread>)
  const [first, second] = await Promise.all([open(), open()])
  expect(first.id).toBe(second.id)
  const path = `${chat}/conversations/${first.id}`
  expect((await request.get(`${path}/messages`, { headers: recipient.headers })).status()).toBe(404)
  const requestKey = randomUUID()
  const message = await checked<Message>(await send(request, sender, first.id, '第一条私信', requestKey))
  expect(await checked(await send(request, sender, first.id, '第一条私信', requestKey))).toEqual(message)
  expect((await send(request, sender, first.id, '换了内容', requestKey)).status()).toBe(409)
  expect((await send(request, sender, first.id, '第二条未获准', randomUUID())).status()).toBe(403)
  expect((await send(request, recipient, first.id, '还未同意', randomUUID())).status()).toBe(403)
  expect((await request.get(`${path}/messages`, { headers: outsider.headers })).status()).toBe(404)
  expect((await request.post(`${path}/accept`, { headers: sender.headers })).status()).toBe(403)
  expect(await checked(await request.get(path, { headers: recipient.headers }))).toMatchObject({ messageRequest: true, canSendMessage: false })
  expect((await request.post(`${path}/accept`, { headers: recipient.headers })).status()).toBe(204)
  expect((await send(request, recipient, first.id, '对方同意了')).status()).toBe(201)
  expect((await send(request, sender, first.id, '新的消息')).status()).toBe(201)

  const latest = await checked<List<Message>>(await request.get(`${path}/messages?limit=2`, { headers: recipient.headers }))
  expect(latest.items.map(item => item.mine)).toEqual([true, false])
  expect(latest.nextCursor).toBe(latest.items[0].id)
  const earlier = await checked<List<Message>>(await request.get(`${path}/messages?before=${latest.nextCursor}`, { headers: recipient.headers }))
  expect(earlier.items.map(item => item.id)).toEqual([message.id])
  const after = await checked<List<Message>>(await request.get(`${path}/messages?after=${latest.items[0].id}`, { headers: recipient.headers }))
  expect(after.items[0].content).toBe('新的消息')
  expect((await request.post(`${path}/read`, { headers: recipient.headers, data: { through: latest.items[0].id } })).status()).toBe(204)
  const unread = () => request.get(`${chat}/unread-count`, { headers: recipient.headers }).then(checked<{ count: number }>)
  expect(await unread()).toEqual({ count: 1 })
  expect(await checked(await request.post(`${path}/pin`, { headers: recipient.headers }))).toMatchObject({ pinned: true })
  expect(await checked(await request.post(`${path}/mute`, { headers: recipient.headers }))).toMatchObject({ muted: true })
  expect(await unread()).toEqual({ count: 0 })
  expect(await checked(await request.get(path, { headers: sender.headers }))).toMatchObject({ pinned: false, muted: false })
  expect((await request.post(`${path}/delete`, { headers: recipient.headers })).status()).toBe(204)
  expect((await checked<List<Thread>>(await request.get(`${chat}/conversations`, { headers: recipient.headers }))).items).toEqual([])
  expect((await checked<List<Message>>(await request.get(`${path}/messages`, { headers: sender.headers }))).items).toHaveLength(3)
  await checked(await send(request, sender, first.id, '删除后收到的新消息'))
  expect((await checked<List<Message>>(await request.get(`${path}/messages`, { headers: recipient.headers }))).items.map(item => item.content))
    .toEqual(['删除后收到的新消息'])

  const rejected = await checked<Thread>(await request.post(`${chat}/conversations/direct/${outsider.profile.id}`, { headers: sender.headers }))
  await checked(await send(request, sender, rejected.id, '另一条会话请求'))
  expect((await request.post(`${chat}/conversations/${rejected.id}/reject`, { headers: outsider.headers })).status()).toBe(204)
  expect((await send(request, sender, rejected.id, '被拒后的消息')).status()).toBe(403)
})

test('Vibely plays a friend clip in place and delivers a reply without a reload', async ({ page, browser, baseURL, request }) => {
  test.setTimeout(50_000)
  const [sender, recipient] = await Promise.all([account(request), account(request)])
  await follow(request, sender, recipient)
  await follow(request, recipient, sender)
  const clip = await publishFixture(request, recipient.headers, `Friends web ${randomUUID()}`, fixture('preview.mp4'))
  const other = await browser.newPage({ baseURL })
  try {
    await loginIn(page, sender, '/friends')
    await expect(page).toHaveURL(/\/friends$/)
    await page.waitForFunction(videoId => performance.getEntriesByName('mediaflow:watch:first-frame')
      .some(entry => (entry as PerformanceMeasure).detail === videoId), clip.videoId, { timeout: 12_000 })
    await page.getByRole('link', { name: '好友列表' }).click()
    await page.getByRole('button', { name: '发私信' }).click()
    await expect(page).toHaveURL(/\/messages\?c=\d+/)
    await page.getByRole('textbox', { name: '私信内容' }).fill('从好友列表发来的消息')
    await page.getByRole('button', { name: '发送消息' }).click()
    await expect(page.getByText('从好友列表发来的消息', { exact: true }).last()).toBeVisible()
    const thread = new URL(page.url()).searchParams.get('c')!
    await loginIn(other, recipient, '/activity')
    await expect(other.getByText(sender.profile.displayName, { exact: true }).last()).toBeVisible()
    await other.goto(`/messages?c=${thread}`)
    await expect(other.getByText('从好友列表发来的消息', { exact: true }).last()).toBeVisible()
    await other.getByRole('textbox', { name: '私信内容' }).fill('收到好友的回复')
    const received = other.waitForResponse(response => response.url().includes(`/conversations/${thread}/messages`)
      && response.request().method() === 'POST' && response.status() === 201)
    await other.getByRole('button', { name: '发送消息' }).click()
    await received
    const started = performance.now()
    await page.bringToFront()
    await expect(page.getByText('收到好友的回复', { exact: true }).last()).toBeVisible({ timeout: 8000 })
    console.log(JSON.stringify({ browserDeliveryMs: Math.round(performance.now() - started) }))

    await checked(await request.put(`${base}/me/privacy`, { headers: recipient.headers, data: { privateAccount: true } }))
    await page.goto('/friends')
    await page.getByRole('button', { name: '分享', exact: true }).click()
    const share = page.getByRole('dialog', { name: '分享视频' })
    await share.getByRole('button', { name: '发给好友' }).click()
    await share.getByLabel('选择好友').selectOption(recipient.profile.id)
    await share.getByRole('button', { name: '发送视频' }).click()
    await expect(share.getByRole('status')).toHaveText('已发送到私信')
    await other.bringToFront()
    await other.getByRole('button', { name: '打开分享的视频' }).click({ timeout: 8000 })
    await expect(other).toHaveURL(new RegExp('/watch/' + clip.videoId))
    await other.waitForFunction(videoId => performance.getEntriesByName('mediaflow:watch:first-frame')
      .some(entry => (entry as PerformanceMeasure).detail === videoId), clip.videoId, { timeout: 12_000 })
  } finally {
    await other.close()
    await checked(await request.delete(`${base}/videos/${clip.videoId}/publication`, { headers: recipient.headers }))
  }
})
