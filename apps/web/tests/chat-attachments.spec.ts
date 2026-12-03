import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { checked } from './feed-fixtures'
import { moderationAccount } from './moderation-fixtures'
import { baseURL, fixture } from './settings'

const chat = '/api/v1/chat/conversations'
type Actor = Awaited<ReturnType<typeof moderationAccount>>
type Headers = Record<string, string>
type Grant = { id: string; uploadUrl: string; requiredHeaders: Record<string, string[]>; expiresAt: string }
type File = { id: string; fileName: string; mediaType: string; sizeBytes: number }
type Message = { id: number; content: string; attachment?: File }

function send(api: APIRequestContext, path: string, headers: Headers, body: object, key = randomUUID()) {
  return api.post(path + '/messages', { headers: { ...headers, 'Idempotency-Key': key }, data: body })
}

function reserve(api: APIRequestContext, path: string, headers: Headers, fileName: string, mediaType: string, bytes: Buffer, key = randomUUID()) {
  return api.post(path + '/attachments', { headers: { ...headers, 'Idempotency-Key': key },
    data: { fileName, mediaType, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('base64') } })
}

function upload(api: APIRequestContext, grant: Grant, bytes: Buffer) {
  const headers = Object.fromEntries(Object.entries(grant.requiredHeaders).map(([name, values]) => [name, values.join(', ')]))
  return api.put(grant.uploadUrl, { headers, data: bytes })
}

async function createThread(api: APIRequestContext, owner: Actor, peer: Actor) {
  const data = await checked<{ id: number }>(await api.post(chat + '/direct/' + peer.id, { headers: owner.headers }))
  return chat + '/' + data.id
}

async function acceptThread(api: APIRequestContext, path: string, owner: Actor, peer: Actor) {
  const first = await checked<Message>(await send(api, path, owner.headers, { content: 'Hello from before the attachment' }))
  expect(first.attachment).toBeUndefined()
  expect((await api.post(path + '/accept', { headers: peer.headers })).status()).toBe(204)
}

async function login(page: Page, credentials: Actor['credentials'], path: string) {
  const thread = path.split('/').at(-1)
  await page.goto('/login?' + new URLSearchParams({ redirect_url: '/messages?c=' + thread }))
  await page.getByLabel('账号', { exact: true }).fill(credentials.username)
  await page.getByLabel('密码', { exact: true }).fill(credentials.password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(new RegExp('/messages\\?c=' + thread + '$'))
}

test('real attachments require an accepted conversation, preserve send idempotency and follow history visibility', async ({ request }) => {
  const [owner, peer, outsider] = await Promise.all([moderationAccount(request), moderationAccount(request), moderationAccount(request)])
  const path = await createThread(request, owner, peer)
  const image = readFileSync(fixture('photo-blue.png'))
  const fileName = '私信附件.png'
  expect((await reserve(request, path, owner.headers, fileName, 'image/png', image)).status()).toBe(403)
  await acceptThread(request, path, owner, peer)
  expect(await checked(await request.get(path, { headers: owner.headers }))).toMatchObject({ canSendAttachment: true })
  expect((await reserve(request, path, outsider.headers, fileName, 'image/png', image)).status()).toBe(404)
  expect((await reserve(request, path, owner.headers, '../a.png', 'image/png', image)).status()).toBe(400)
  expect((await reserve(request, path, owner.headers, 'invalid.svg', 'image/svg+xml', image)).status()).toBe(400)
  const key = randomUUID()
  const issue = () => reserve(request, path, owner.headers, fileName, 'image/png', image, key).then(checked<Grant>)
  const grant = await issue()
  expect((await issue()).id).toBe(grant.id)
  expect((await reserve(request, path, owner.headers, 'other.png', 'image/png', image, key)).status()).toBe(409)
  const data = { attachmentId: grant.id }
  const read = path + '/attachments/' + grant.id
  expect((await request.get(read, { headers: owner.headers })).status()).toBe(404)
  expect((await send(request, path, peer.headers, data)).status()).toBe(404)
  const sendKey = randomUUID()
  const sendSame = () => send(request, path, owner.headers, data, sendKey)
  expect((await sendSame()).status()).toBe(409)
  expect((await upload(request, grant, image)).status()).toBe(200)
  const sent = await checked<Message>(await sendSame())
  expect(sent).toMatchObject({ content: '图片附件', attachment: { id: grant.id, fileName, sizeBytes: image.length, mediaType: 'image/png' } })
  expect(await checked<Message>(await sendSame())).toEqual(sent)
  expect((await send(request, path, owner.headers, data)).status()).toBe(409)
  expect((await request.get(read)).status()).toBe(401)
  expect((await request.get(read, { headers: outsider.headers })).status()).toBe(404)
  const file = await request.get(read, { headers: peer.headers })
  expect(file.status()).toBe(200)
  expect(file.headers()['content-disposition']).toContain('attachment')
  expect(file.headers()['cache-control']).toContain('no-store')
  expect(await file.body()).toEqual(image)
  const received = await checked<{ items: Message[] }>(await request.get(path + '/messages', { headers: peer.headers }))
  expect(received.items.map(item => item.id)).toHaveLength(2)
  expect(received.items[1].attachment).toEqual(sent.attachment)
  const wrong = await checked<Grant>(await reserve(request, path, owner.headers, 'not-a-pdf.pdf', 'application/pdf', image))
  expect((await upload(request, wrong, image)).status()).toBe(200)
  expect((await send(request, path, owner.headers, { attachmentId: wrong.id })).status()).toBe(409)
  expect((await request.post(path + '/delete', { headers: peer.headers })).status()).toBe(204)
  expect((await request.get(read, { headers: peer.headers })).status()).toBe(404)
  expect((await request.get(read, { headers: owner.headers })).status()).toBe(200)
})

test('Vibely uploads attachments from the chat picker and retries the unsent file before preview and download', async ({ page, browser, request }) => {
  const [owner, peer] = await Promise.all([moderationAccount(request), moderationAccount(request)])
  const path = await createThread(request, owner, peer)
  await acceptThread(request, path, owner, peer)
  await page.setViewportSize({ width: 390, height: 844 })
  await login(page, owner.credentials, path)
  const trigger = page.getByRole('button', { name: '添加附件' })
  await expect(trigger).toBeEnabled()
  let uploads = 0
  await page.route('**/chat-attachments/**/file?*', async route => {
    if (route.request().method() === 'PUT' && ++uploads === 2) await route.abort()
    else await route.continue()
  })
  const chooser = page.waitForEvent('filechooser')
  await trigger.click()
  await (await chooser).setFiles([
    { name: '图片附件.png', mimeType: 'image/png', buffer: readFileSync(fixture('photo-blue.png')) },
    { name: '短片附件.mp4', mimeType: 'video/mp4', buffer: readFileSync(fixture('preview.mp4')) },
  ])
  const dialog = page.getByRole('dialog', { name: '发送附件' })
  await dialog.getByRole('button', { name: '发送附件（2）' }).click()
  await expect(dialog.getByRole('alert')).toContainText('附件发送失败')
  await expect(dialog.getByText('短片附件.mp4')).toBeVisible()
  await expect(dialog.getByText('图片附件.png')).toHaveCount(0)
  await dialog.getByRole('button', { name: '发送附件（1）' }).click()
  await expect(dialog).toBeHidden()
  expect(uploads).toBe(3)
  const messages = await checked<{ items: Message[] }>(await request.get(path + '/messages', { headers: peer.headers }))
  expect(messages.items.flatMap(item => item.attachment?.fileName ?? [])).toEqual(['图片附件.png', '短片附件.mp4'])
  const receiver = await browser.newContext({ baseURL, acceptDownloads: true })
  try {
    const inbox = await receiver.newPage()
    await login(inbox, peer.credentials, path)
    const image = inbox.locator('[aria-label="附件 图片附件.png"]')
    await image.getByRole('button', { name: '预览' }).click()
    await expect.poll(() => image.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    const clip = inbox.locator('[aria-label="附件 短片附件.mp4"]')
    await clip.getByRole('button', { name: '预览' }).click()
    await expect.poll(() => clip.locator('video').evaluate(video => (video as HTMLVideoElement).readyState)).toBeGreaterThan(0)
    const saving = inbox.waitForEvent('download')
    await image.getByRole('button', { name: '下载' }).click()
    const download = await saving
    expect(download.suggestedFilename()).toBe('图片附件.png')
    expect(readFileSync(await download.path())).toEqual(readFileSync(fixture('photo-blue.png')))
  } finally {
    await receiver.close()
  }
})

test('cleanup removes abandoned uploads and extra versions while retaining the sent version @chat-attachment-ttl', async ({ request }) => {
  test.skip(process.env.MEDIAFLOW_TEST_CHAT_ATTACHMENT_TTL !== '1', 'Requires the isolated stack and short attachment TTL.')
  const [owner, peer] = await Promise.all([moderationAccount(request), moderationAccount(request)])
  const path = await createThread(request, owner, peer)
  await acceptThread(request, path, owner, peer)
  const bytes = readFileSync(fixture('photo-blue.png'))
  const draft = await checked<Grant>(await reserve(request, path, owner.headers, 'abandoned.png', 'image/png', bytes))
  const sent = await checked<Grant>(await reserve(request, path, owner.headers, 'sent.png', 'image/png', bytes))
  expect((await upload(request, draft, bytes)).status()).toBe(200)
  const first = await upload(request, sent, bytes)
  expect(first.status()).toBe(200)
  await checked(await send(request, path, owner.headers, { attachmentId: sent.id }))
  const duplicate = await upload(request, sent, bytes)
  expect(duplicate.status()).toBe(200)
  const version = (headers: Record<string, string>) => Buffer.from(headers['x-amz-version-id'].replaceAll('-', ''), 'hex')
  const retained = version(first.headers())
  const extra = version(duplicate.headers())
  expect(retained).not.toEqual(extra)
  const metadata = (id: string) => execFileSync('docker', ['exec', 'mediaflow-release-test-minio-1', 'sh', '-c',
    'if [ -f "$1" ]; then cat "$1"; fi', 'sh', '/data/mediaflow-source/chat-attachments/' + id + '/file/xl.meta'])
  expect(metadata(draft.id).length).toBeGreaterThan(0)
  expect(metadata(sent.id).includes(retained)).toBe(true)
  expect(metadata(sent.id).includes(extra)).toBe(true)
  const start = performance.now()
  await expect.poll(() => metadata(draft.id).length, { timeout: 30_000, intervals: [600, 1000] }).toBe(0)
  await expect.poll(() => metadata(sent.id).includes(extra), { timeout: 10_000 }).toBe(false)
  expect(metadata(sent.id).includes(retained)).toBe(true)
  const saved = await request.get(path + '/attachments/' + sent.id, { headers: peer.headers })
  expect(saved.status()).toBe(200)
  expect(await saved.body()).toEqual(bytes)
  console.log('chat attachment cleanup ' + JSON.stringify({ elapsedMs: Math.round(performance.now() - start),
    abandonedVersionsRemoved: 1, unnecessarySentVersionsRemoved: 1, sentVersionsRetained: 1 }))
})
