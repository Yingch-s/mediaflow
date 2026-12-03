import React, { useState } from 'react'
import { Link } from 'react-router-dom'
import { request } from '@mediaflow/api'
import { inputClass } from './LoginPage.jsx'
import { appealStates } from '@/mediaflow/appealStates.js'

const messages = {
  not_suspended: '此账号当前没有可申诉的管理员停用记录。',
  invalid_request: '请核对账号和申诉说明。',
}

export function AccountAppealPage() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [receipt, setReceipt] = useState(null)

  async function submit(event) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    const lookup = event.nativeEvent.submitter?.value === 'status'
    const explanation = String(form.get('explanation')).trim()
    setReceipt(null)
    setError('')
    if (!lookup && !explanation) {
      setError('请填写申诉说明。')
      return
    }

    const credentials = { username: String(form.get('username')).trim(), password: String(form.get('password')) }
    setBusy(true)
    try {
      const path = '/auth/account-appeals' + (lookup ? '/status' : '')
      setReceipt(await request(path, { method: 'POST', body: lookup ? credentials : { ...credentials, explanation } }))
    } catch (failure) {
      const fallback = { 401: '账号或密码不正确。', 404: '没有找到该账号的申诉记录。', 429: '请求过于频繁，请稍后重试。' }
      setError(messages[failure.code] || fallback[failure.status] || '暂时无法完成请求，请重试。')
    } finally {
      setBusy(false)
    }
  }

  return <main className="grid min-h-dvh place-items-center p-4">
    <section aria-labelledby="account-appeal-heading" className="vibely-auth-card w-full max-w-[520px] rounded-2xl border border-zinc-800 bg-zinc-950 p-6 shadow-2xl sm:p-8">
      <h1 id="account-appeal-heading" className="text-2xl font-bold">账号申诉</h1>
      <p className="mt-2 text-sm text-zinc-400">账号被管理员停用后，可以凭原账号和密码提交申诉或查询审核结果。</p>
      <form className="mt-5 space-y-4" onSubmit={submit}>
        <label className="grid gap-1.5 text-sm">账号
          <input className={inputClass} name="username" autoComplete="username" maxLength={64} required />
        </label>
        <label className="grid gap-1.5 text-sm">密码
          <input className={inputClass} name="password" autoComplete="current-password" type="password" required />
        </label>
        <label className="grid gap-1.5 text-sm">申诉说明
          <textarea className={inputClass + ' min-h-24 py-2'} name="explanation" rows={4} maxLength={1000}
            placeholder="提交时填写说明，查询时可留空" />
        </label>
        {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
        <div className="grid grid-cols-2 gap-3">
          <button type="submit" value="submit" disabled={busy}
            className="rounded-lg bg-rose-600 px-3 py-2 font-semibold text-white hover:bg-rose-500 disabled:opacity-60">提交申诉</button>
          <button type="submit" value="status" disabled={busy}
            className="rounded-lg border border-zinc-700 px-3 py-2 font-semibold hover:bg-zinc-900 disabled:opacity-60">查询申诉</button>
        </div>
      </form>
      {receipt && <section role="status" className="mt-5 space-y-1 rounded-lg border border-zinc-800 p-3 text-sm">
        <p>审核状态 · <strong>{appealStates[receipt.state]}</strong></p>
        <p className="break-all text-zinc-400">回执编号 {receipt.id}</p>
        {receipt.decisionNote && <p className="whitespace-pre-wrap break-words">{receipt.decisionNote}</p>}
        {receipt.state === 'APPROVED' && <p>账号已恢复，可以返回登录。</p>}
      </section>}
      <Link to="/login" className="mt-5 inline-block text-sm font-semibold text-rose-300 hover:underline">返回登录</Link>
    </section>
  </main>
}
