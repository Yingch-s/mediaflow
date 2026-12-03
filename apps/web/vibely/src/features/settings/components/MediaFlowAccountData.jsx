import React, { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { request } from '@mediaflow/api'

const control = 'rounded-lg border border-zinc-700 px-4 py-2 text-sm hover:bg-zinc-800 disabled:opacity-50'
const field = 'block w-full rounded-lg border border-zinc-700 bg-zinc-900 p-2.5 text-sm'

export function MediaFlowAccountData({ token, logout }) {
  const [exporting, setExporting] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [operation, setOperation] = useState(null)
  const navigate = useNavigate()

  async function exportData() {
    setExporting(true)
    setFeedback('')
    try {
      const data = await request('/me/data-export', {}, token)
      const file = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = url
      link.download = 'mediaflow-account.json'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setFeedback('已生成账号数据文件。')
    } catch {
      setFeedback('暂时无法导出，请稍后重试。')
    } finally {
      setExporting(false)
    }
  }

  async function closeAccount(data) {
    const deleting = operation === 'delete'
    await request(deleting ? '/me/account' : '/me/deactivation',
      { method: deleting ? 'DELETE' : 'POST', body: data }, token)
    await logout()
    navigate('/login?status=' + (deleting ? 'deleted' : 'deactivated'), { replace: true })
  }

  return <div className="space-y-4 border-t border-zinc-800 py-4">
    <div>
      <h3 className="text-sm font-semibold">账号数据</h3>
      <p className="my-2 text-xs text-zinc-400">下载 JSON，包含资料、作品记录、互动及你发送的私信。</p>
      <button type="button" className={control} onClick={exportData} disabled={exporting}>
        {exporting ? '正在导出…' : '下载账号数据'}
      </button>
      {feedback && <p role="status" className="mt-2 text-sm text-zinc-300">{feedback}</p>}
    </div>
    <div>
      <h3 className="mb-2 text-sm font-semibold">账号管理</h3>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={control} onClick={() => setOperation('deactivate')}>暂时停用账号</button>
        <button type="button" className={control + ' text-rose-400'} onClick={() => setOperation('delete')}>永久删除账号</button>
      </div>
    </div>
    {operation && <CloseAccountDialog key={operation} deleting={operation === 'delete'}
      onClose={() => setOperation(null)} onSubmit={closeAccount} />}
  </div>
}

function CloseAccountDialog({ deleting, onClose, onSubmit }) {
  const dialog = useRef(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const title = deleting ? '永久删除账号' : '暂时停用账号'
  useEffect(() => { dialog.current?.showModal() }, [])

  async function submit(event) {
    event.preventDefault()
    if (busy) return
    const data = Object.fromEntries(new FormData(event.currentTarget))
    if (deleting && data.confirmation !== 'DELETE') {
      setError('请输入 DELETE 确认。')
      return
    }
    setBusy(true)
    setError('')
    try {
      await onSubmit(data)
    } catch (failure) {
      setError(failure.code === 'invalid_password' ? '当前密码不正确。' : '暂时无法处理账号，请稍后重试。')
      setBusy(false)
    }
  }

  return <dialog ref={dialog} aria-label={title} onCancel={event => {
    event.preventDefault()
    if (!busy) onClose()
  }} className="m-auto w-[min(28rem,calc(100%-2rem))] rounded-xl border border-zinc-700 bg-zinc-950 p-5 text-zinc-100 backdrop:bg-black/65">
    <h2 className="text-lg font-semibold">{title}</h2>
    <p className="my-3 text-sm leading-relaxed text-zinc-300">
      {deleting ? '删除后无法恢复。公开主页和作品会下线，账号资料和媒体会清理。已发送的私信会以已删除账号的名义留在对方会话。'
        : '所有设备都会退出登录，主页和作品会暂时隐藏。以后可用当前密码恢复。'}
    </p>
    <form onSubmit={submit} className="space-y-3">
      <label className="grid gap-1 text-sm">当前账号密码
        <input className={field} type="password" name="password" autoComplete="current-password" required />
      </label>
      {deleting && <label className="grid gap-1 text-sm">输入 DELETE 确认删除
        <input className={field} name="confirmation" autoComplete="off" spellCheck={false} required />
      </label>}
      {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={control} onClick={onClose} disabled={busy}>取消</button>
        <button type="submit" className={control + ' border-rose-500 bg-rose-600 text-white'} disabled={busy}>
          {busy ? '正在处理…' : deleting ? '确认删除' : '确认停用'}
        </button>
      </div>
    </form>
  </dialog>
}
