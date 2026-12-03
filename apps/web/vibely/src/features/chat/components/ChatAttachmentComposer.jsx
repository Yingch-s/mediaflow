import React from 'react'
import { IoClose, IoDocumentOutline, IoTrashOutline } from 'react-icons/io5'

export function ChatAttachmentComposer({ items, error, busy, onClose, onRemove, onPick, onSend }) {
  if (!items.length) return null
  return <div role="dialog" aria-label="发送附件" aria-modal="true"
    className="fixed inset-0 z-60 flex items-center justify-center bg-black/70 p-4">
    <section className="w-full max-w-[460px] rounded-xl border border-zinc-700 bg-zinc-800 p-4 text-zinc-100 shadow-2xl">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-xl font-bold">发送附件</h3>
        <button type="button" onClick={onClose} disabled={busy} aria-label="关闭附件选择"
          className="rounded-full p-2 hover:bg-zinc-700 disabled:opacity-60"><IoClose className="text-xl" /></button>
      </div>
      <ul className="grid max-h-[45dvh] grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
        {items.map(item => <li key={item.attempt.messageKey} className="min-w-0 space-y-1 rounded bg-zinc-900 p-2">
          {item.kind === 'image' && <img src={item.previewUrl} alt="" className="h-24 w-full rounded object-contain" />}
          {item.kind === 'video' && <video src={item.previewUrl} preload="metadata" muted playsInline className="h-24 w-full rounded object-contain" />}
          {item.kind === 'document' && <IoDocumentOutline className="mx-auto h-24 w-8 text-zinc-400" aria-hidden />}
          <div className="flex items-center gap-1">
            <p className="min-w-0 flex-1 truncate text-xs" title={item.file.name}>{item.file.name}</p>
            <button type="button" onClick={() => onRemove(item)} disabled={busy} aria-label={'移除 ' + item.file.name}
              className="rounded p-1 hover:bg-zinc-700 disabled:opacity-60"><IoTrashOutline /></button>
          </div>
        </li>)}
      </ul>
      {error && <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>}
      <div className="mt-3 flex justify-between gap-2 text-sm">
        <button type="button" onClick={onPick} disabled={busy || items.length >= 8}
          className="rounded border border-zinc-600 px-3 py-2 hover:bg-zinc-700 disabled:opacity-60">继续选择</button>
        <button type="button" onClick={onSend} disabled={busy}
          className="rounded bg-rose-600 px-3 py-2 font-semibold text-white hover:bg-rose-500 disabled:opacity-60">
          {busy ? '正在发送…' : '发送附件（' + items.length + '）'}
        </button>
      </div>
    </section>
  </div>
}
