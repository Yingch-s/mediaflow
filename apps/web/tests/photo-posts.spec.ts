import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext } from '@playwright/test'
import type { AccountProfile, FeedPage, FeedVideo } from '../src/api'
import { checked } from './feed-fixtures'
import { album, imageFile, newPhotoDraft, photoBody, photoGrant, photoInputs, photos, publishedWork,
  type Gallery, type PhotoDraft } from './photo-fixtures'
import { fixture, minioOrigin } from './settings'

const base = '/api/v1'

async function account(api: APIRequestContext) {
  const username = `photo_${randomUUID().slice(0, 12)}`
  const password = 'Photo test test 1!'
  const session = await checked<{ accessToken: string }>(await api.post(base + '/auth/register', {
    data: { username, password, displayName: username },
  }))
  const headers = { Authorization: 'Bearer ' + session.accessToken }
  const profile = await checked<AccountProfile>(await api.get(base + '/me/profile', { headers }))
  return { username, password, headers, id: profile.id }
}

test('photo drafts validate ordered immutable objects and share the Feed permission rules', async ({ request }) => {
  const [owner, viewer] = await Promise.all([account(request), account(request)])
  const images = photoInputs()
  const body = photoBody('Album API ' + randomUUID(), images)
  const createHeaders = { ...owner.headers, 'Idempotency-Key': randomUUID() }
  const draft = await checked<PhotoDraft>(await request.post(photos, { data: body, headers: createHeaders }))
  const id = draft.videoId
  const draftPath = photos + '/' + id
  const complete = () => request.post(draftPath + '/complete', { headers: owner.headers })
  const publish = () => request.put(publishedWork(id), { headers: owner.headers })
  try {
    expect(await checked(await request.post(photos, { data: body, headers: createHeaders }))).toEqual(draft)
    expect((await request.post(photos, { data: { ...body, files: [...body.files].reverse() }, headers: createHeaders })).status()).toBe(409)
    expect((await request.get(draftPath, { headers: viewer.headers })).status()).toBe(404)
    expect((await request.get(album(id))).status()).toBe(404)
    expect((await publish()).status()).toBe(409)
    const movieUpload = await request.post(`${base}/videos/${id}/uploads`, {
      headers: { ...owner.headers, 'Idempotency-Key': randomUUID() }, data: { sizeBytes: 32768, mediaType: 'video/mp4' },
    })
    expect(movieUpload.status()).toBe(404)

    const second = await photoGrant(request, owner.headers, id, 2)
    const first = await photoGrant(request, owner.headers, id, 1)
    expect(new URL(second.uploadUrl).origin).toBe(minioOrigin)
    expect((await request.put(second.uploadUrl, { headers: second.headers, data: images[1].bytes })).ok()).toBe(true)
    expect((await complete()).status()).toBe(409)
    const wrong = Buffer.from(images[0].bytes)
    wrong[wrong.length - 1] ^= 1
    expect((await request.put(first.uploadUrl, { headers: first.headers, data: wrong })).ok()).toBe(false)
    expect((await request.put(first.uploadUrl, { headers: first.headers, data: images[0].bytes })).ok()).toBe(true)
    const [stored, replay] = await Promise.all([complete(), complete()].map(response => response.then(checked<PhotoDraft>)))
    expect(stored.status).toBe('UPLOADED')
    expect(replay).toEqual(stored)
    expect((await request.get(draftPath + '/preview', { headers: viewer.headers })).status()).toBe(404)
    expect((await checked<Gallery>(await request.get(draftPath + '/preview', { headers: owner.headers }))).images).toHaveLength(2)
    await checked(await publish())
    expect((await request.get(`${base}/feed/${id}/playback`)).status()).toBe(404)
    expect((await request.post(`${base}/videos/${id}/processing/retry`, { headers: owner.headers })).status()).toBe(404)
    const feed = await checked<FeedPage>(await request.get(base + '/feed', { params: { startAt: id } }))
    expect(feed.items[0]).toMatchObject({ videoId: id, mediaKind: 'PHOTO', coverUrl: album(id) + '/1' })
    expect((await request.get(album(id) + '/1', { maxRedirects: 0 })).status()).toBe(307)

    const published = await checked<Gallery>(await request.get(album(id)))
    expect(published.images.map(image => image.position)).toEqual([1, 2])
    const version = (url: string) => new URL(url).searchParams.get('versionId')
    expect(version(published.images[0].url)).toBeTruthy()
    const stale = await request.put(first.uploadUrl, { headers: first.headers, data: images[0].bytes })
    expect(stale.ok()).toBe(true)
    const reread = await checked<Gallery>(await request.get(album(id)))
    expect(version(reread.images[0].url)).toBe(version(published.images[0].url))
    for (const item of reread.images) {
      const result = await request.get(item.url)
      expect(result.headers()['content-type']).toBe(images[item.position - 1].mediaType)
      expect(await result.body()).toEqual(images[item.position - 1].bytes)
    }

    await checked(await request.put(`${base}/me/following/${owner.id}`, { headers: viewer.headers }))
    await checked(await request.put(base + '/me/privacy', { headers: owner.headers, data: { privateAccount: true } }))
    expect((await request.get(album(id))).status()).toBe(404)
    expect((await request.get(album(id) + '/1')).status()).toBe(404)
    expect((await checked<FeedVideo>(await request.get(`${base}/feed/${id}`, { headers: viewer.headers }))).coverUrl).toBeNull()
    expect((await checked<Gallery>(await request.get(album(id), { headers: viewer.headers }))).images).toHaveLength(2)

    await checked(await request.delete(publishedWork(id), { headers: owner.headers }))
    expect((await request.get(album(id), { headers: viewer.headers })).status()).toBe(404)
    expect((await checked<Gallery>(await request.get(draftPath + '/preview', { headers: owner.headers }))).images).toHaveLength(2)
  } finally {
    await checked(await request.delete(publishedWork(id), { headers: owner.headers }))
  }
})

test('valid checksums still require decodable images and an unfinished album stays pending', async ({ request }) => {
  const owner = await account(request)
  const invalid = imageFile('image/png', Buffer.from('This is a synthetic non-image fixture.'))
  const draft = await newPhotoDraft(request, owner.headers, 'Invalid photo bytes', [photoInputs()[1], invalid])
  const id = draft.videoId
  for (const [index, image] of [photoInputs()[1], invalid].entries()) {
    const grant = await photoGrant(request, owner.headers, id, index + 1)
    expect((await request.put(grant.uploadUrl, { headers: grant.headers, data: image.bytes })).ok()).toBe(true)
  }
  const failed = await request.post(photos + '/' + id + '/complete', { headers: owner.headers })
  expect(failed.status()).toBe(409)
  expect(await failed.json()).toMatchObject({ code: 'photo_invalid' })
  expect((await checked<PhotoDraft>(await request.get(photos + '/' + id, { headers: owner.headers }))).status).toBe('PENDING_UPLOAD')
  expect((await request.put(publishedWork(id), { headers: owner.headers })).status()).toBe(409)
})

test('Vibely Studio uploads and reorders photos, then Feed reads the album in place', async ({ page, request }) => {
  const owner = await account(request)
  const heading = '手机图文 ' + randomUUID().slice(0, 8)
  const path = '/vibelystudio/upload/post/photo'
  let id: string | null = null
  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(path)
    await expect(page).toHaveURL(/\/login\?/)
    await page.getByLabel('账号', { exact: true }).fill(owner.username)
    await page.getByLabel('密码', { exact: true }).fill(owner.password)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await page.getByLabel('图文标题').fill(heading)
    await page.getByLabel('作品说明').fill('手机图文验收说明')
    await page.getByLabel('话题').fill('手机图文')
    await page.getByLabel('选择图片').setInputFiles([fixture('photo-blue.png'), fixture('photo-orange.jpg')])
    await page.getByRole('button', { name: '将第 2 张向前移动' }).click()
    const upload = page.waitForRequest(call => new URL(call.url()).origin === minioOrigin && call.method() === 'PUT')
    await page.getByRole('button', { name: '保存草稿', exact: true }).click()
    expect((await upload).headers()['authorization']).toBeUndefined()
    await expect(page.getByText('图文草稿已保存', { exact: true })).toBeVisible()
    id = new URL(page.url()).searchParams.get('work')!
    expect(id).toBeTruthy()
    expect((await request.get(album(id))).status()).toBe(404)
    await page.reload()
    await expect(page.getByRole('button', { name: '发布图文', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '发布图文', exact: true }).click()
    await expect(page.getByText('图文已发布', { exact: true })).toBeVisible()
    const confirmed = await checked<Gallery>(await request.get(album(id)))
    expect((await request.get(confirmed.images[0].url)).headers()['content-type']).toBe('image/jpeg')
    await page.getByRole('link', { name: '查看图文' }).click()
    await expect(page).toHaveURL(new RegExp('/watch/' + id))
    const first = page.getByRole('img', { name: heading + ' · 第 1 张图' })
    await expect.poll(() => first.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
    await page.getByRole('button', { name: '下一张图' }).click()
    const second = page.getByRole('img', { name: heading + ' · 第 2 张图' })
    await expect(second).toBeVisible()
    await expect(page.getByText('手机图文验收说明', { exact: true })).toBeVisible()
    await expect(page.locator('video[aria-label^="播放 "]')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '分享', exact: true })).toBeVisible()

    await page.goto('/vibelystudio/posts')
    const row = page.getByRole('row').filter({ hasText: heading })
    await expect(row).toContainText('图文')
    await expect(row).toContainText('已发布')
    await row.getByRole('link', { name: '编辑', exact: true }).click()
    await expect(page.getByRole('img', { name: heading + ' · 第 1 张图' })).toBeVisible()
    await page.getByLabel('作品说明', { exact: true }).fill('编辑后 Feed 可见')
    await page.getByRole('button', { name: '保存更改' }).click()
    await expect(page.getByText('已保存', { exact: true })).toBeVisible()
    const detail = await checked<FeedVideo>(await request.get(`${base}/feed/${id}`))
    expect(detail).toMatchObject({ videoId: id, description: '编辑后 Feed 可见', mediaKind: 'PHOTO' })
  } finally {
    if (id) await checked(await request.delete(publishedWork(id), { headers: owner.headers }))
  }
})
