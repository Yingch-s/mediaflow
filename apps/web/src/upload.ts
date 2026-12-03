import { ApiError, type Api, type UploadLink, type Video } from './api'

export const maximumFileSize = 512 * 1024 * 1024
const multipartThreshold = 32 * 1024 * 1024
const partSize = 8 * 1024 * 1024
const concurrentParts = 3
const contentType = 'video/mp4'

export type UploadStage = 'preparing' | 'transferring' | 'confirming'

export interface UploadAttempt {
  videoId?: string
  registrationKey: string
  sessionKey: string
  link?: UploadLink
  put?: 'unknown' | 'complete'
  manifest?: { file: File; checksums: string[] }
}

export function newAttempt(videoId?: string): UploadAttempt {
  return { videoId, registrationKey: crypto.randomUUID(), sessionKey: crypto.randomUUID() }
}

export function validateFile(file: File): string | null {
  if (!file.name.toLowerCase().endsWith('.mp4') || (file.type && file.type !== contentType)) {
    return '请选择 MP4 文件。'
  }
  if (file.size === 0 || file.size > maximumFileSize) return '文件大小须在 1 字节到 512 MiB 之间。'
  return null
}

function replaceSession(attempt: UploadAttempt) {
  attempt.link = undefined
  attempt.put = undefined
  attempt.sessionKey = crypto.randomUUID()
}

class TransferError extends Error {}

function putFile(link: Pick<UploadLink, 'uploadUrl' | 'requiredHeaders'>, file: Blob,
  onBytes: (bytes: number) => void, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    const interrupted = () => new DOMException('Upload canceled', 'AbortError')
    if (signal.aborted) {
      reject(interrupted())
      return
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onBytes(Math.min(file.size, event.loaded))
    }
    xhr.onload = () => xhr.status >= 200 && xhr.status < 300
      ? resolve()
      : reject(new TransferError('直传失败。重试前会检查文件是否已到达存储。'))
    xhr.onerror = () => reject(new TransferError('文件传输中断，请重试。'))
    xhr.ontimeout = () => reject(new TransferError('文件传输超时，请重试。'))
    xhr.onabort = () => reject(interrupted())
    xhr.onloadend = () => signal.removeEventListener('abort', abort)
    xhr.open('PUT', link.uploadUrl)
    xhr.timeout = 120_000
    const signedHeaders = Object.entries(link.requiredHeaders)
    if (file.type && !signedHeaders.some(([name]) => name.toLowerCase() === 'content-type')) {
      xhr.setRequestHeader('Content-Type', contentType)
    }
    for (const [name, values] of signedHeaders) xhr.setRequestHeader(name, values.join(', '))
    signal.addEventListener('abort', abort, { once: true })
    xhr.send(file)
  })
}

interface MultipartProgress {
  uploadId: string
  partSizeBytes: number
  receivedParts: number[]
  completed: boolean
}

async function uploadParts(api: Api, videoId: string, attempt: UploadAttempt, file: File,
  onStage: (stage: UploadStage) => void, onProgress: (percent: number) => void, signal: AbortSignal) {
  if (attempt.manifest?.file !== file) {
    const checksums: string[] = []
    for (let start = 0; start < file.size; start += partSize) {
      signal.throwIfAborted()
      const bytes = await file.slice(start, start + partSize).arrayBuffer()
      const digest = await crypto.subtle.digest('SHA-256', bytes)
      checksums.push(btoa(String.fromCharCode(...new Uint8Array(digest))))
    }
    attempt.manifest = { file, checksums }
  }

  const path = `/videos/${videoId}/multipart-upload`
  const session = await api<MultipartProgress>(path, {
    method: 'PUT', body: { sizeBytes: file.size, partChecksums: attempt.manifest.checksums }, signal,
  })
  if (session.completed) {
    onProgress(100)
    return
  }
  const slices = attempt.manifest.checksums.map((_, index) =>
    file.slice(index * session.partSizeBytes, (index + 1) * session.partSizeBytes))
  const received = new Set(session.receivedParts)
  const loaded = slices.map((slice, index) => received.has(index + 1) ? slice.size : 0)
  const missing = slices.map((_, index) => index + 1).filter((number) => !received.has(number))
  const updateProgress = () => onProgress(Math.round(loaded.reduce((total, size) => total + size, 0) * 100 / file.size))
  const group = new AbortController()
  const transferSignal = AbortSignal.any([signal, group.signal])
  const uploadPath = `${path}/${session.uploadId}`
  async function transfer() {
    for (let number = missing.shift(); number !== undefined; number = missing.shift()) {
      transferSignal.throwIfAborted()
      const index = number - 1
      const link = await api<Pick<UploadLink, 'uploadUrl' | 'requiredHeaders'>>(`${uploadPath}/parts/${number}`, {
        method: 'POST', signal: transferSignal,
      })
      await putFile(link, slices[index], (bytes) => {
        loaded[index] = bytes
        updateProgress()
      }, transferSignal)
      loaded[index] = slices[index].size
      updateProgress()
    }
  }
  onStage('transferring')
  updateProgress()
  try {
    await Promise.all(Array.from({ length: Math.min(concurrentParts, missing.length) }, transfer))
  } catch (failure) {
    group.abort()
    throw failure
  }

  onStage('confirming')
  await api(`${uploadPath}/complete`, { method: 'POST', signal })
}

export async function uploadVideo(
  api: Api,
  attempt: UploadAttempt,
  file: File,
  metadata: { title: string; tags: string[] },
  onStage: (stage: UploadStage) => void,
  onProgress: (percent: number) => void,
  signal: AbortSignal,
  onDraftRegistered: (videoId: string) => void,
) {
  onStage('preparing')
  if (!attempt.videoId) {
    const created = await api<Video>('/videos', {
      method: 'POST', body: metadata, key: attempt.registrationKey, signal,
    })
    attempt.videoId = created.videoId
    if (file.size > multipartThreshold && !signal.aborted) onDraftRegistered(created.videoId)
  }
  const videoId = attempt.videoId
  if (file.size > multipartThreshold) return uploadParts(api, videoId, attempt, file, onStage, onProgress, signal)
  const confirm = async (link: UploadLink) => {
    onStage('confirming')
    return api<{ videoId: string; status: 'UPLOADED' }>(`/uploads/${link.uploadId}/complete`, {
      method: 'POST', signal,
    })
  }

  if (attempt.link && attempt.put) {
    try {
      return await confirm(attempt.link)
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'upload_expired') {
        replaceSession(attempt)
      } else if (!(attempt.put === 'unknown' && failure instanceof ApiError
          && ['object_missing', 'object_mismatch'].includes(failure.code))) {
        throw failure
      }
    }
  }

  if (attempt.link && Date.parse(attempt.link.expiresAt) <= Date.now()) replaceSession(attempt)
  if (!attempt.link) {
    onStage('preparing')
    const createLink = () => api<UploadLink>(`/videos/${videoId}/uploads`, {
      method: 'POST', body: { sizeBytes: file.size, mediaType: contentType }, key: attempt.sessionKey, signal,
    })
    try {
      attempt.link = await createLink()
    } catch (failure) {
      if (!(failure instanceof ApiError && failure.code === 'upload_expired')) throw failure
      replaceSession(attempt)
      attempt.link = await createLink()
    }
  }

  onStage('transferring')
  onProgress(0)
  attempt.put = 'unknown'
  await putFile(attempt.link, file.slice(0, file.size, contentType),
    (bytes) => onProgress(Math.round(bytes * 100 / file.size)), signal)
  onProgress(100)
  attempt.put = 'complete'
  return confirm(attempt.link)
}

export function uploadErrorMessage(failure: unknown): string {
  if (failure instanceof TransferError) return failure.message
  if (failure instanceof ApiError) {
    switch (failure.code) {
      case 'storage_unavailable': return '暂时无法确认上传。请稍后重试确认。'
      case 'upload_expired': return '上传链接已过期，重试时会重新申请。'
      case 'object_mismatch': return '存储中的文件与上传会话不符，请重新选择文件。'
      case 'object_missing': return '存储暂时找不到文件，请重试。'
      case 'multipart_file_mismatch': return '这与上次上传的文件不同。请选择原文件继续，或清除已上传分片后重新开始。'
      case 'multipart_incomplete': return '还有分片未上传成功。请重试补传。'
      case 'not_found': return '找不到该作品，或当前账号无权访问。'
      case 'already_uploaded': return '该作品已确认上传，请在我的作品中查看。'
      case 'invalid_request': return '上传信息有误，请检查标题和文件。'
    }
  }
  return '请求未完成，请检查网络后重试。'
}
