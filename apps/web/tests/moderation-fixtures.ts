import { randomUUID } from 'node:crypto'
import type { APIRequestContext } from '@playwright/test'
import type { AccountProfile, Login } from '../src/api'
import { checked } from './feed-fixtures'
import { newPhotoDraft, photoGrant, photoInputs, photos, publishedWork, type PhotoDraft } from './photo-fixtures'
import { password } from './settings'

export const admin = '/api/v1/admin'
export const reportPath = (work: string) => '/api/v1/feed/' + work + '/reports'
export const resolutionPath = (id: string) => admin + '/moderation/reports/' + id + '/resolution'
export const adminWorkPath = (id: string) => admin + '/posts/' + id

export async function moderationAccount(api: APIRequestContext) {
  const username = 'mod_' + randomUUID().slice(0, 10)
  const credentials = { username, password: 'Moderation test !' }
  const session = await checked<Login>(await api.post('/api/v1/auth/register', { data: { ...credentials, displayName: username } }))
  const headers = { Authorization: 'Bearer ' + session.accessToken }
  const profile = await checked<AccountProfile>(await api.get('/api/v1/me/profile', { headers }))
  return { headers, id: profile.id, credentials }
}

export async function moderationAdmin(api: APIRequestContext) {
  const credentials = { username: 'mediaflow-admin', password: password('admin') }
  const session = await checked<Login>(await api.post('/api/v1/auth/login', { data: credentials }))
  return { headers: { Authorization: 'Bearer ' + session.accessToken }, credentials }
}

export async function publishedPhoto(api: APIRequestContext, headers: Record<string, string>, title: string) {
  const [image] = photoInputs()
  const work = await newPhotoDraft(api, headers, title, [image])
  const grant = await photoGrant(api, headers, work.videoId, 1)
  const put = await api.put(grant.uploadUrl, { data: image.bytes, headers: grant.headers })
  if (!put.ok()) throw new Error('Synthetic photo PUT failed with HTTP ' + put.status())
  await put.dispose()
  await checked<PhotoDraft>(await api.post(photos + '/' + work.videoId + '/complete', { headers }))
  await checked(await api.put(publishedWork(work.videoId), { headers }))
  return work.videoId
}
