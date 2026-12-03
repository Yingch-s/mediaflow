import { useEffect, useState } from 'react'
import { request } from '@mediaflow/api'
import { putSignedFile } from './uploadFiles.js'

export const photoComposerPath = '/vibelystudio/upload/post/photo'
export const photoDraftPath = (id) => '/photos/' + encodeURIComponent(id)

export { fileManifest as photoManifest } from './uploadFiles.js'

export async function uploadPhoto(id, slot, file, token) {
  const grant = await request(photoDraftPath(id) + '/slots/' + slot + '/upload', { method: 'POST' }, token)
  const response = await putSignedFile(grant, file)
  if (!response.ok) throw new Error('photo_upload_failed')
}

export function usePhotoGallery(videoId, token, owner = false) {
  const path = videoId ? (owner ? photoDraftPath(videoId) + '/preview'
    : '/feed/' + encodeURIComponent(videoId) + '/photos') : ''
  const [data, setData] = useState(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    let timer
    async function load() {
      try {
        const result = await request(path, { signal: controller.signal }, token)
        if (controller.signal.aborted) return
        setData({ path, token, images: result.images.map(image => image.url), error: '' })
        const expiry = Date.parse(result.images[0]?.expiresAt)
        if (Number.isFinite(expiry)) timer = window.setTimeout(load, Math.max(1000, expiry - Date.now() - 5000))
      } catch (failure) {
        if (controller.signal.aborted) return
        setData({ path, token, images: [], error: failure.status === 404 ? '图文暂时不可用。' : '暂时无法读取图片。' })
      }
    }
    void load()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [path, token, attempt])

  return {
    images: data?.path === path && data.token === token ? data.images : [],
    error: data?.path === path && data.token === token ? data.error : '',
    retry: () => setAttempt(value => value + 1),
  }
}
