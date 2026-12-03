import React from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'

export function StudioLogin() {
  const { pathname, search } = useLocation()
  return <Navigate to={`/login?${new URLSearchParams({ redirect_url: pathname + search })}`} replace />
}

export function MoveRoute({ to }) {
  const { search, hash } = useLocation()
  return <Navigate to={{ pathname: to, search, hash }} replace />
}

const workingPaths = new Set([
  '/', '/watch', '/feed', '/foryou', '/login', '/signin', '/upload', '/studio', '/studio/upload', '/studio/videos',
  '/vibelystudio', '/vibelystudio/posts', '/vibelystudio/upload', '/vibelystudio/upload/post/photo',
  '/favorites', '/404', '/signup', '/settings', '/profile', '/admin/monitor',
  '/admin', '/admin/dashboard', '/admin/users', '/admin/banned-users', '/admin/posts', '/admin/moderation',
  '/account/appeal', '/admin/ban-appeals',
  '/live', '/live/create',
  '/friends', '/messages', '/activity', '/vibelystudio/comments', '/vibelystudio/analytics',
  '/following', '/explore', '/search', '/vibelystudio/inspiration', '/support',
  '/legal/page/row/terms-of-service', '/legal/page/row/privacy-policy',
])

export function RouteStatus() {
  const { pathname } = useLocation()
  const route = pathname.replace(/\/+$/, '') || '/'
  if (workingPaths.has(route) || /^\/watch\/[^/]+$/.test(route) || /^\/@[^/]+$/.test(route)
    || /^\/(?:tag|explore\/view)\/[^/]+$/.test(route) || /^\/[^/]+\/video\/[\da-f-]{36}$/i.test(route)
    || /^\/vibelystudio\/(?:upload\/post|comment|analytics)\/[\da-f-]{36}$/i.test(route)
    || /^\/admin\/posts\/[\da-f-]{36}$/i.test(route)
    || /^\/live\/[\da-f-]{36}(?:\/host)?$/i.test(route) || /^\/replay\/[\da-f-]{36}$/i.test(route)) return null
  return <aside className="fixed inset-x-0 bottom-16 z-[150] mx-auto flex w-max max-w-[calc(100%-1.25rem)] flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-lg border border-zinc-700 bg-zinc-950 px-4 py-2 text-center text-sm text-zinc-100 shadow-lg lg:bottom-4" aria-label="功能接入状态">
    <span>此页面沿用 Vibely 界面，MediaFlow 功能接入中。</span>
    <Link to="/" className="font-semibold text-rose-300 hover:underline">返回观看</Link>
  </aside>
}
