import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { APIRequestContext } from '@playwright/test'
import type { FeedPage, PlaybackLink, UploadLink } from '../src/api'
import { password } from './settings'

export async function checked<T>(response: Awaited<ReturnType<APIRequestContext['get']>>): Promise<T> {
  if (!response.ok()) throw new Error(`Unexpected HTTP ${response.status()}`)
  return response.json() as Promise<T>
}

export async function login(api: APIRequestContext, account: 'creator' | 'viewer' = 'creator') {
  const result = await checked<{ accessToken: string }>(await api.post('/api/v1/auth/login', {
    data: { username: account, password: password(account) },
  }))
  return { Authorization: `Bearer ${result.accessToken}` }
}

export async function register(api: APIRequestContext, auth: Record<string, string>, title: string) {
  return checked<{ videoId: string }>(await api.post('/api/v1/videos', {
    data: { title }, headers: { ...auth, 'Idempotency-Key': randomUUID() },
  }))
}

export async function uploadSource(api: APIRequestContext, auth: Record<string, string>, videoId: string, bytes: Buffer) {
  const target = await checked<UploadLink>(await api.post(`/api/v1/videos/${videoId}/uploads`, {
    data: { sizeBytes: bytes.length, mediaType: 'video/mp4' },
    headers: { ...auth, 'Idempotency-Key': randomUUID() },
  }))
  const headers = Object.fromEntries(Object.entries(target.requiredHeaders).map(([name, values]) => [name, values.join(', ')]))
  const put = await api.put(target.uploadUrl, { headers: { 'content-type': 'video/mp4', ...headers }, data: bytes })
  if (!put.ok()) throw new Error(`MinIO upload failed with HTTP ${put.status()}`)
  await put.dispose()
  const confirmed = await checked<{ sourceVersion: string }>(await api.post(
    `/api/v1/uploads/${target.uploadId}/complete`, { headers: auth }))
  return { target, headers, version: confirmed.sourceVersion }
}

export async function publishFixture(api: APIRequestContext, auth: Record<string, string>, title: string, file: string) {
  const { videoId } = await register(api, auth, title)
  await uploadSource(api, auth, videoId, readFileSync(file))
  await checked(await api.put(`/api/v1/videos/${videoId}/publication`, { headers: auth }))
  return { videoId, title }
}

export const readFeed = async (api: APIRequestContext, limit: number, cursor?: string) =>
  checked<FeedPage>(await api.get('/api/v1/feed', { params: { limit, ...(cursor ? { cursor } : {}) } }))

export const playback = async (api: APIRequestContext, videoId: string) =>
  checked<PlaybackLink>(await api.get(`/api/v1/feed/${videoId}/playback`))
