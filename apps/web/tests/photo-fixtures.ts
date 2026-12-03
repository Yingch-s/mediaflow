import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { APIRequestContext } from '@playwright/test'
import { checked } from './feed-fixtures'
import { fixture } from './settings'

export const photos = '/api/v1/photos'
export const album = (id: string) => '/api/v1/feed/' + id + '/photos'
export const publishedWork = (id: string) => '/api/v1/videos/' + id + '/publication'

export type PhotoFile = { bytes: Buffer; mediaType: string; sizeBytes: number; sha256: string }
type Upload = { uploadUrl: string; requiredHeaders: Record<string, string[]>; expiresAt: string }
export type PhotoDraft = { videoId: string; title: string; description: string; status: 'PENDING_UPLOAD' | 'UPLOADED';
  tags: string[]; files: { position: number; mediaType: string; sizeBytes: number; sha256: string }[] }
export type Gallery = { images: { position: number; url: string; expiresAt: string }[] }

export function imageFile(mediaType: string, bytes: Buffer): PhotoFile {
  return { bytes, mediaType, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('base64') }
}

export function photoInputs() {
  return [imageFile('image/png', readFileSync(fixture('photo-blue.png'))),
    imageFile('image/jpeg', readFileSync(fixture('photo-orange.jpg')))]
}

export function photoBody(title: string, images: PhotoFile[]) {
  return { title, description: '在 Feed 内阅读两张图片', tags: ['图文'],
    files: images.map(({ mediaType, sha256, sizeBytes }) => ({ mediaType, sha256, sizeBytes })) }
}

export async function newPhotoDraft(api: APIRequestContext, auth: Record<string, string>, title: string, images: PhotoFile[]) {
  return checked<PhotoDraft>(await api.post(photos, { headers: { ...auth, 'Idempotency-Key': randomUUID() }, data: photoBody(title, images) }))
}

export async function photoGrant(api: APIRequestContext, auth: Record<string, string>, videoId: string, position: number) {
  const grant = await checked<Upload>(await api.post(`${photos}/${videoId}/slots/${position}/upload`, { headers: auth }))
  const headers = Object.fromEntries(Object.entries(grant.requiredHeaders).map(([name, values]) => [name, values.join(', ')]))
  return { ...grant, headers }
}
