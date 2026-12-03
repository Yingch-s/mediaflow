import React, { useEffect, useRef, useState } from 'react'
import { IoDownloadOutline, IoDocumentOutline } from 'react-icons/io5'
import { getChatAttachment } from '../api/chatApi.js'

export function ChatAttachment({ thread, file, token }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState('')
  const pending = useRef(null)
  const previewUrl = useRef('')
  const image = file.mediaType.startsWith('image/')
  const video = file.mediaType === 'video/mp4'

  useEffect(() => () => {
    pending.current?.abort()
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current)
  }, [])

  async function read(download) {
    if (busy) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const blob = await getChatAttachment(thread, file.id, token, controller.signal)
      if (controller.signal.aborted) return
      const url = URL.createObjectURL(blob)
      if (download) {
        const link = document.createElement('a')
        link.href = url
        link.download = file.fileName
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      } else {
        if (previewUrl.current) URL.revokeObjectURL(previewUrl.current)
        previewUrl.current = url
        setPreview(url)
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.status === 404 ? '附件已不可访问。' : '无法读取附件，请重试。')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <div className="max-w-64 space-y-2 rounded-xl bg-zinc-800 p-3 text-sm text-zinc-100 sm:max-w-80" aria-label={'附件 ' + file.fileName}>
    <p className="flex items-start gap-2"><IoDocumentOutline className="mt-0.5 shrink-0" aria-hidden />
      <span className="break-all">{file.fileName}</span></p>
    {preview && (image
      ? <img src={preview} alt={file.fileName} className="max-h-64 rounded object-contain" />
      : <video src={preview} aria-label={file.fileName} className="max-h-64 w-full rounded" controls playsInline
        onError={() => setError('浏览器无法预览此视频，可以下载后播放。')} />)}
    <div className="flex flex-wrap gap-3 text-xs">
      {(image || video) && !preview && <button type="button" disabled={busy} onClick={() => void read(false)}
        className="font-semibold text-rose-300 hover:underline disabled:opacity-60">预览</button>}
      <button type="button" disabled={busy} onClick={() => void read(true)}
        className="inline-flex items-center gap-1 font-semibold text-zinc-200 hover:underline disabled:opacity-60">
        <IoDownloadOutline aria-hidden />下载</button>
    </div>
    {busy && <p role="status" className="text-xs text-zinc-400">正在读取附件…</p>}
    {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
  </div>
}
