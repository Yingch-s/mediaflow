import { StrictMode, useState, type FormEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, Navigate, NavLink, Outlet, Route, Routes } from 'react-router-dom'
import {
  CircleAlert, Film, LayoutList, LogOut, Play, UploadCloud,
} from 'lucide-react'
import { ApiError } from './api'
import { AuthProvider, useAuth } from './auth'
import { UploadRoute, WorksPage } from './studio'
import { WatchPage } from './watch'
import './styles.css'

function Brand() {
  return <div className="brand"><span className="brand-mark"><Play size={17} fill="currentColor" /></span>
    <span>MediaFlow</span></div>
}

function Notice({ children }: { children: ReactNode }) {
  return <div className="notice" role="alert"><CircleAlert size={18} /><span>{children}</span></div>
}

function LoginPage() {
  const { session, signIn } = useAuth()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      await signIn(String(values.get('username') ?? '').trim(), String(values.get('password') ?? ''))
    } catch (failure) {
      setError(failure instanceof ApiError && failure.status === 401 ? '账号或密码不正确。' : '连接失败，请稍后重试。')
    } finally {
      setBusy(false)
    }
  }

  if (session) return <Navigate to="/studio/upload" replace />
  return <main className="login-layout">
    <section className="login-brand-panel">
      <Brand />
      <div className="login-brand-copy">
        <Film size={32} strokeWidth={1.4} />
        <h1>创作者工作台</h1>
        <p>上传短视频，管理你的作品。</p>
      </div>
    </section>
    <section className="login-content" aria-labelledby="login-heading">
      <form className="login-form" onSubmit={submit}>
        <h2 id="login-heading">登录工作台</h2>
        <label>账号<input name="username" autoComplete="username" required maxLength={64} /></label>
        <label>密码<input name="password" type="password" autoComplete="current-password" required /></label>
        {error && <Notice>{error}</Notice>}
        <button className="button primary" type="submit" disabled={busy}>{busy ? '正在登录…' : '登录'}</button>
        <Link className="login-watch" to="/watch">观看短视频</Link>
      </form>
    </section>
  </main>
}

function StudioLayout() {
  const { session, signOut } = useAuth()
  if (!session) return <Navigate to="/login" replace />

  return <div className="studio">
    <aside className="sidebar">
      <Brand />
      <nav className="studio-nav" aria-label="工作台导航">
        <NavLink to="/studio/upload"><UploadCloud size={19} />上传视频</NavLink>
        <NavLink to="/studio/videos"><LayoutList size={19} />我的作品</NavLink>
        <NavLink to="/watch"><Play size={19} />观看短视频</NavLink>
      </nav>
      <div className="sidebar-account">
        <span className="avatar" aria-hidden="true">{session.username.slice(0, 1).toUpperCase()}</span>
        <span className="account-name">{session.username}</span>
        <button className="sign-out icon-button" type="button" aria-label="退出登录" onClick={signOut}><LogOut size={18} /></button>
      </div>
    </aside>
    <main className="workspace"><Outlet /></main>
  </div>
}

const root = document.getElementById('root')
if (!root) throw new Error('Mount element not found.')
createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/watch" element={<WatchPage brand={<Brand />} />} />
          <Route element={<StudioLayout />}>
            <Route path="/studio/upload" element={<UploadRoute />} />
            <Route path="/studio/videos" element={<WorksPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/studio/upload" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
)
