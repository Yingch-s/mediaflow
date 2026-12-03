import React, { useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { IoClose, IoEyeOffOutline, IoEyeOutline } from 'react-icons/io5'
import { useAuth } from '@/features/auth/hooks/useAuth.js'
import { GuestAuthCloseButton } from '@/features/auth/store/GuestAuthUiContext.jsx'
import { resolvePostLoginDestination } from '@/features/auth/utils/loginRedirect.js'

export const inputClass = 'h-12 w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 text-base text-zinc-100 focus:border-zinc-400'

export function LoginPage({ asModal = false }) {
  const { token, login, reactivateAccount, user } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [params] = useSearchParams()
  const [revealed, setRevealed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reactivate, setReactivate] = useState(false)
  const status = params.get('status')
  const notice = status === 'deactivated' ? '账号已停用。登录时可选择恢复。'
    : status === 'deleted' ? '账号已永久关闭。' : ''
  const destination = resolvePostLoginDestination(params, user?.role)
  const signupParams = new URLSearchParams(params)
  if (asModal && !signupParams.has('redirect_url')) signupParams.set('redirect_url', location.pathname + location.search)
  if (token) return <Navigate to={destination} replace />

  async function submit(event) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      const enter = reactivate ? reactivateAccount : login
      const profile = await enter(String(form.get('username')).trim(), String(form.get('password')))
      navigate(resolvePostLoginDestination(params, profile?.role), { replace: !asModal })
    } catch (failure) {
      setReactivate(failure.code === 'account_deactivated')
      if (failure.code === 'account_deactivated') setError('此账号已自助停用。继续可以恢复账号和原有作品。')
      else if (failure.code === 'account_suspended') setError('此账号已被管理员停用。可提交申诉或查看审核结果。')
      else setError(failure.status === 401 ? '账号或密码不正确。' : '登录失败，请稍后重试。')
      setBusy(false)
    }
  }

  const content = (
    <section aria-labelledby="mediaflow-login-title" className="vibely-auth-card w-full max-w-[520px] rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl">
      <div className="flex justify-end p-4">
        <GuestAuthCloseButton asModal={asModal} aria-label="关闭登录"><IoClose className="text-2xl" /></GuestAuthCloseButton>
      </div>
      <div className="mx-auto max-w-[380px] px-5 pb-8">
        <h1 id="mediaflow-login-title" className="mb-6 text-center text-3xl font-bold">登录工作台</h1>
        {notice && <p role="status" className="mb-4 text-sm text-zinc-300">{notice}</p>}
        <form className="space-y-4" onSubmit={submit}>
          <label className="block space-y-1.5 text-sm"><span>账号</span>
            <input className={inputClass} name="username" autoComplete="username" maxLength={64} required onChange={() => {
              if (reactivate) {
                setReactivate(false)
                setError('')
              }
            }} />
          </label>
          <div className="relative">
            <label className="block space-y-1.5 text-sm"><span>密码</span>
              <input className={`${inputClass} pr-12`} name="password" autoComplete="current-password" type={revealed ? 'text' : 'password'} required />
            </label>
            <button type="button" className="absolute right-3 bottom-3 text-xl text-zinc-400" aria-label={revealed ? '隐藏密码' : '显示密码'}
              onClick={() => setRevealed(value => !value)}>{revealed ? <IoEyeOutline /> : <IoEyeOffOutline />}</button>
          </div>
          {error && <p className="text-sm text-rose-400" role="alert">{error}</p>}
          <button disabled={busy} className="h-11 w-full rounded-lg bg-rose-600 font-semibold text-white hover:bg-rose-500 disabled:opacity-70">
            {busy ? '正在登录…' : reactivate ? '恢复账号并登录' : '登录'}
          </button>
        </form>
        <Link className="mt-4 block text-center text-sm font-semibold text-rose-300 hover:underline" to={`/signup?${signupParams}`}>注册账号</Link>
        <Link className="mt-4 block text-center text-sm text-zinc-400 hover:text-zinc-100" to="/account/appeal">账号申诉</Link>
        {!asModal && <Link className="mt-4 block text-center text-sm text-zinc-400 hover:text-zinc-100" to="/">观看短视频</Link>}
      </div>
    </section>
  )
  return asModal ? (
    <div role="dialog" aria-modal="true" aria-labelledby="mediaflow-login-title"
      className="fixed inset-0 z-[200] grid place-items-center overflow-y-auto bg-black/65 p-4">
      {content}
    </div>
  ) : <main className="grid min-h-dvh place-items-center p-4">{content}</main>
}

export default LoginPage
