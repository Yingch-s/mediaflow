import React, { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { IoClose } from 'react-icons/io5'
import { useAuth } from '@/features/auth/hooks/useAuth.js'
import { GuestAuthCloseButton } from '@/features/auth/store/GuestAuthUiContext.jsx'
import { inputClass } from '@/features/auth/pages/LoginPage.jsx'
import { resolveSafeLoginRedirect } from '@/features/auth/utils/loginRedirect.js'

export function MediaFlowSignup({ asModal = false }) {
  const { register } = useAuth()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    if (busy) return
    const data = Object.fromEntries(new FormData(event.currentTarget))
    if (data.password !== data.confirm) return setError('两次输入的密码不一致。')
    if (Array.from(data.password).length < 12) return setError('密码至少 12 个字符。')
    if (new TextEncoder().encode(data.password).length > 72) return setError('密码最多 72 个 UTF-8 字节。')
    setBusy(true)
    setError('')
    try {
      await register({ username: data.username.trim(), displayName: data.displayName.trim(), password: data.password })
      navigate(resolveSafeLoginRedirect(params) || '/profile', { replace: true })
    } catch (failure) {
      setError(failure.status === 409 ? '这个账号名已被使用。'
        : failure.status === 429 ? '操作过于频繁，请稍后再试。' : '注册失败，请检查账号名和密码。')
      setBusy(false)
    }
  }

  const fields = [
    { name: 'username', label: '账号', autoComplete: 'username', minLength: 2, maxLength: 24, pattern: '[a-zA-Z0-9][a-zA-Z0-9._\\-]{1,23}' },
    { name: 'displayName', label: '显示名称', autoComplete: 'nickname', maxLength: 80 },
    { name: 'password', label: '密码', type: 'password', autoComplete: 'new-password', minLength: 12, maxLength: 72 },
    { name: 'confirm', label: '确认密码', type: 'password', autoComplete: 'new-password', minLength: 12, maxLength: 72 },
  ]
  const card = (
    <section aria-labelledby="mediaflow-signup-title" className="vibely-auth-card w-full max-w-[520px] rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl">
      <div className="flex justify-end p-4">
        <GuestAuthCloseButton asModal={asModal} aria-label="关闭注册"><IoClose className="text-2xl" /></GuestAuthCloseButton>
      </div>
      <div className="mx-auto max-w-[380px] px-5 pb-8">
        <h1 id="mediaflow-signup-title" className="mb-6 text-center text-3xl font-bold">注册账号</h1>
        <form className="space-y-4" onSubmit={submit}>
          {fields.map(({ label, ...field }) => (
            <label key={field.name} className="block space-y-1.5 text-sm"><span>{label}</span>
              <input className={inputClass} required {...field} />
            </label>
          ))}
          <p className="text-xs text-zinc-400">账号支持字母、数字、点、下划线和连字符。密码至少 12 个字符。</p>
          {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
          <button className="h-11 w-full rounded-lg bg-rose-600 font-semibold text-white hover:bg-rose-500 disabled:opacity-70" disabled={busy}>
            {busy ? '正在注册…' : '注册'}
          </button>
        </form>
        <Link to={`/login?${params}`} className="mt-4 block text-center text-sm text-zinc-400 hover:text-zinc-100">已有账号，去登录</Link>
      </div>
    </section>
  )
  return asModal ? (
    <div role="dialog" aria-modal="true" aria-labelledby="mediaflow-signup-title" className="fixed inset-0 z-[240] grid place-items-center overflow-y-auto bg-black/65 p-4">
      {card}
    </div>
  ) : <main className="grid min-h-dvh place-items-center p-4">{card}</main>
}
