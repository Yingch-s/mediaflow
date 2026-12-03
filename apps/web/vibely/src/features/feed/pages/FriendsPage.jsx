import React, { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { apiClient } from '@/shared/api/client.js'
import { useAuth } from '@/features/auth/hooks/useAuth.js'
import { CreatorGridShell } from '@/features/feed/components/CreatorGridShell.jsx'
import { VerticalVideoFeed } from '@/features/feed/components/VerticalVideoFeed.jsx'
import { AvatarImage } from '@/shared/components/AvatarImage.jsx'
import { DEFAULT_AVATAR_URL } from '@/features/profile/utils/avatarUrl.js'

function FriendsList({ token, user, logout }) {
  const navigate = useNavigate()
  const [items, setItems] = useState([])
  const [cursor, setCursor] = useState(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState(false)
  async function load(next, signal) {
    setBusy(true)
    setError(false)
    try {
      const result = await apiClient.getFriendsPage(token, { cursor: next, signal })
      if (signal?.aborted) return
      setItems(previous => next ? [...previous, ...result.items] : result.items)
      setCursor(result.nextCursor)
    } catch { if (!signal?.aborted) setError(true) }
    finally { if (!signal?.aborted) setBusy(false) }
  }
  useEffect(() => {
    const request = new AbortController()
    void load(null, request.signal)
    return () => request.abort()
  }, [token])
  async function openMessage(friend) {
    try {
      const thread = await apiClient.createOrGetDirectConversation(friend.id, token)
      navigate('/messages?c=' + encodeURIComponent(thread.id))
    } catch { setError(true) }
  }

  return (
    <CreatorGridShell activeMenu="friends" token={token} user={user} onLogout={logout}>
      <section className="mx-auto min-w-0 w-full max-w-2xl px-4 py-5" aria-labelledby="friends-list-title">
        <div className="flex items-center justify-between gap-3 border-b border-zinc-800 pb-4">
          <h1 id="friends-list-title" className="text-xl font-bold">好友列表</h1>
          <Link to="/friends" className="rounded-lg border border-zinc-700 px-3 py-2 text-sm hover:bg-zinc-900">好友作品</Link>
        </div>
        {busy && <p role="status" className="py-4 text-sm text-zinc-400">正在读取好友…</p>}
        {error && <div role="alert" className="flex justify-between gap-2 py-4 text-sm text-rose-400">
          <span>暂时无法完成操作。</span><button type="button" onClick={() => void load(null)}>重试</button>
        </div>}
        {!busy && !error && !items.length && <p className="py-5 text-sm text-zinc-400">互相关注后会出现在这里。 <Link to="/explore" className="text-rose-400">发现作者</Link></p>}
        <ul className="divide-y divide-zinc-800">
          {items.map(friend => (
            <li key={friend.id} className="flex items-center justify-between gap-3 py-3">
              <Link to={'/@' + encodeURIComponent(friend.username)} className="flex min-w-0 items-center gap-3">
                <AvatarImage src={friend.avatarUrl || DEFAULT_AVATAR_URL} alt="" className="h-10 w-10 rounded-full object-cover" />
                <div className="min-w-0"><p className="truncate font-semibold">{friend.displayName}</p><p className="truncate text-xs text-zinc-400">@{friend.username}</p></div>
              </Link>
              <button type="button" onClick={() => void openMessage(friend)} className="shrink-0 rounded-lg bg-rose-600 px-3 py-2 text-sm text-white">发私信</button>
            </li>
          ))}
        </ul>
        {cursor && <button type="button" disabled={busy} onClick={() => void load(cursor)} className="mt-3 text-sm text-rose-400">加载更多</button>}
      </section>
    </CreatorGridShell>
  )
}

export function FriendsPage() {
  const { token, user, logout, authReady } = useAuth()
  const [params] = useSearchParams()
  useEffect(() => { document.title = '好友 | Vibely' }, [])
  if (params.get('view') === 'list') return <FriendsList token={token} user={user} logout={logout} />
  return <VerticalVideoFeed token={token} user={user} onLogout={logout} authReady={authReady} feedMode="friends" activeMenuId="friends" />
}

export default FriendsPage
