import React, { useEffect, useRef, useState } from 'react'
import { useTheme } from '@/shared/theme/ThemeContext.jsx'
import { moderationError } from '@/features/admin/api/moderationApi.js'

const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
export const adminDate = value => value ? dateTime.format(new Date(value)) : '—'
export const actionLabels = {
  WORK_REMOVED: '下架作品',
  WORK_RESTORED: '恢复作品',
  REPORT_DISMISSED: '驳回举报',
  ACCOUNT_SUSPENDED: '停用账号',
  ACCOUNT_RESTORED: '恢复账号',
  ACCOUNT_APPEAL_APPROVED: '批准账号申诉',
  ACCOUNT_APPEAL_REJECTED: '驳回账号申诉',
}

export function workStatus(work) {
  if (work.removedAt) return '已下架'
  if (work.authorSuspendedAt) return '作者账号已停用'
  if (work.publishedAt) return '已发布'
  return work.status === 'UPLOADED' ? '草稿' : '待上传'
}

export function useAdminStyles() {
  const { resolved } = useTheme()
  const light = resolved === 'light'
  return {
    panel: `rounded-xl border p-4 ${light ? 'border-zinc-200 bg-white' : 'border-zinc-800 bg-zinc-900/70'}`,
    field: `rounded-lg border px-3 py-2 text-sm ${light ? 'border-zinc-300 bg-white' : 'border-zinc-700 bg-zinc-950'}`,
    button: `inline-flex items-center rounded-lg border px-3 py-2 text-sm disabled:opacity-50 ${light ? 'border-zinc-300 hover:bg-zinc-100' : 'border-zinc-700 hover:bg-zinc-800'}`,
    line: light ? 'border-zinc-200' : 'border-zinc-800',
    muted: light ? 'text-zinc-600' : 'text-zinc-400',
  }
}

export function AdminResult({ result, empty, children }) {
  if (result.error) return <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-rose-500">
    {result.error}<button type="button" className="underline" onClick={result.reload}>重试</button>
  </div>
  if (result.busy) return <p role="status" className="text-sm">正在读取…</p>
  if (empty) return <p className="text-sm">{empty}</p>
  return children
}

export function ModerationDialog({ title, onClose, onConfirm, children }) {
  const dialog = useRef(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const styles = useAdminStyles()
  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  async function submit(event) {
    event.preventDefault()
    if (busy || !note.trim()) return
    setBusy(true)
    setError('')
    try {
      await onConfirm(note.trim())
      onClose()
    } catch (failure) {
      setError(moderationError(failure))
      setBusy(false)
    }
  }

  return <dialog ref={dialog} aria-label={title} onCancel={event => {
    event.preventDefault()
    if (!busy) onClose()
  }} className={`m-auto w-[min(30rem,calc(100%-2rem))] text-inherit backdrop:bg-black/60 ${styles.panel}`}>
    <h2 className="text-lg font-semibold">{title}</h2>
    <div className={`mt-2 break-words text-sm ${styles.muted}`}>{children}</div>
    <form onSubmit={submit} className="mt-4 space-y-4">
      <label className="grid gap-1 text-sm">操作说明
        <textarea required maxLength={500} rows={3} className={styles.field} value={note}
          onChange={event => setNote(event.target.value)} disabled={busy} />
      </label>
      {error && <p role="alert" className="text-sm text-rose-500">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={styles.button} onClick={onClose} disabled={busy}>取消</button>
        <button type="submit" className={`rounded-lg bg-[#FE2C55] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50`}
          disabled={busy || !note.trim()}>{busy ? '正在处理…' : '确认'}</button>
      </div>
    </form>
  </dialog>
}
