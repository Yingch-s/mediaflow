import React, { useEffect, useId, useRef, useState } from 'react'
import { IoClose, IoCopyOutline } from 'react-icons/io5'
import { buildVideoWatchUrl } from '@/features/post/utils/videoPublicId.js'
import { useAuth } from '@/features/auth/hooks/useAuth.js'
import { apiClient } from '@/shared/api/client.js'
import { SHARED_VIDEO_ID_PREFIX } from '@/features/chat/utils/chatMessagePreview.js'
import { recordMediaFlowShare } from '@/mediaflow/playbackTelemetry.js'

export function ShareLinkDialog({ video, onClose }) {
  const { token } = useAuth()
  const headingId = useId()
  const dialog = useRef(null)
  const input = useRef(null)
  const [notice, setNotice] = useState('')
  const [friends, setFriends] = useState(null)
  const [peer, setPeer] = useState('')
  const [busy, setBusy] = useState(false)
  const attempt = useRef(null)
  const url = buildVideoWatchUrl(video.publicId)

  useEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => element.close()
  }, [])

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url)
      setNotice('已复制分享链接')
      void recordMediaFlowShare(video.publicId, 'copy', token).catch(() => {})
    } catch {
      input.current?.focus()
      input.current?.select()
      setNotice('已选中链接，可手动复制。')
    }
  }

  async function showFriends() {
    setBusy(true)
    try { setFriends(await apiClient.getMentionableFriends(token)) }
    catch { setNotice('暂时无法读取好友。') }
    finally { setBusy(false) }
  }

  async function send(event) {
    event.preventDefault()
    if (!peer || busy) return
    setBusy(true)
    const key = attempt.current?.peer === peer ? attempt.current.key : crypto.randomUUID()
    attempt.current = { peer, key }
    try {
      const conversation = await apiClient.createOrGetDirectConversation(peer, token)
      await apiClient.sendChatMessage(conversation.id, SHARED_VIDEO_ID_PREFIX + video.publicId, token, key)
      setNotice('已发送到私信')
      void recordMediaFlowShare(video.publicId, 'message', token, key).catch(() => {})
      setPeer('')
      attempt.current = null
    } catch { setNotice('发送失败，可重试。') }
    finally { setBusy(false) }
  }

  return <dialog ref={dialog} aria-labelledby={headingId}
    onCancel={event => { event.preventDefault(); onClose() }}
    className="vibely-keep-dark fixed inset-0 m-auto w-11/12 max-w-md rounded-2xl border border-zinc-700 bg-zinc-950 p-5 text-zinc-100 shadow-2xl backdrop:bg-black/60">
    <div className="mb-4 flex items-center justify-between gap-3">
      <h2 id={headingId} className="text-lg font-bold">分享视频</h2>
      <button type="button" aria-label="关闭分享" onClick={onClose} className="grid h-9 w-9 place-items-center rounded-full hover:bg-zinc-800">
        <IoClose className="text-xl" aria-hidden />
      </button>
    </div>
    <label className="block space-y-1.5 text-sm">
      <span>分享链接</span>
      <input ref={input} readOnly value={url} className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-base" />
    </label>
    <div className="mt-4 flex flex-wrap items-center gap-3">
      <button type="button" onClick={() => void copyLink()} className="inline-flex items-center gap-2 rounded-lg bg-[#e11d48] px-4 py-2 font-semibold text-white">
        <IoCopyOutline aria-hidden />复制链接
      </button>
      <p className="text-sm text-zinc-300" role="status">{notice}</p>
    </div>
    {token && friends === null && <button type="button" disabled={busy} onClick={() => void showFriends()} className="mt-4 rounded-lg border border-zinc-700 px-3 py-2 text-sm">发给好友</button>}
    {friends?.length === 0 && <p className="mt-4 text-sm text-zinc-400">互相关注的账号会出现在这里。</p>}
    {friends?.length > 0 && <form onSubmit={send} className="mt-4 flex items-end gap-2">
      <label className="min-w-0 flex-1 space-y-1.5 text-sm">选择好友
        <select className="block w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2" value={peer} onChange={event => setPeer(event.target.value)}>
          <option value="">选择好友</option>
          {friends.map(friend => <option key={friend.id} value={friend.id}>{friend.displayName || friend.username}</option>)}
        </select>
      </label>
      <button disabled={!peer || busy} className="rounded-lg bg-rose-600 px-3 py-2 text-sm text-white disabled:opacity-50">发送视频</button>
    </form>}
  </dialog>
}

