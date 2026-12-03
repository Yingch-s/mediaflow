import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { IoChevronBack, IoPlayOutline } from 'react-icons/io5'
import { useAuth } from '@mediaflow/auth'
import { buildVideoWatchPath } from '@/features/post/utils/videoPublicId.js'

export function BookmarksPage() {
  const { api } = useAuth()
  const [items, setItems] = useState([])
  const [cursor, setCursor] = useState(null)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState(null)
  const [removing, setRemoving] = useState(null)
  const requestRef = useRef(null)
  const mutationRef = useRef(null)

  const load = useCallback(async (after = null) => {
    if (requestRef.current) return
    const controller = new AbortController()
    requestRef.current = controller
    setLoading(true)
    setFailure(null)
    const query = new URLSearchParams({ limit: '20' })
    if (after) query.set('cursor', after)
    try {
      const page = await api(`/me/bookmarks?${query}`, { signal: controller.signal })
      if (controller.signal.aborted) return
      setItems(previous => {
        const entries = after ? previous : []
        const known = new Set(entries.map(item => item.video.videoId))
        return [...entries, ...page.items.filter(item => !known.has(item.video.videoId))]
      })
      setCursor(page.nextCursor)
    } catch {
      if (!controller.signal.aborted) setFailure({ message: '暂时无法读取收藏。', cursor: after })
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null
        setLoading(false)
      }
    }
  }, [api])

  useEffect(() => {
    void load()
    return () => {
      requestRef.current?.abort()
      requestRef.current = null
    }
  }, [load])

  async function removeBookmark(id) {
    if (mutationRef.current || requestRef.current) return
    mutationRef.current = id
    setRemoving(id)
    setFailure(null)
    try {
      await api(`/feed/${encodeURIComponent(id)}/bookmarks`, { method: 'DELETE' })
      setItems(previous => previous.filter(item => item.video.videoId !== id))
    } catch (error) {
      if (error.status === 404) setItems(previous => previous.filter(item => item.video.videoId !== id))
      else setFailure({ message: '暂时无法取消收藏，请重试。' })
    } finally {
      mutationRef.current = null
      setRemoving(null)
    }
  }

  return <main className="min-h-dvh bg-black px-4 py-7 text-zinc-100 sm:px-8">
    <div className="mx-auto max-w-3xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">我的收藏</h1>
        <Link to="/" className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 px-3 py-2 text-sm hover:bg-zinc-800">
          <IoChevronBack aria-hidden />返回 Feed
        </Link>
      </header>
      {failure && <div className="space-y-1">
        <p role="alert" className="text-sm text-rose-300">{failure.message}</p>
        {Object.hasOwn(failure, 'cursor') && <button type="button" onClick={() => void load(failure.cursor)}
          className="text-sm font-semibold underline">重试读取</button>}
      </div>}
      {!loading && !failure && !cursor && items.length === 0 && <p className="py-8 text-center text-zinc-400">还没有收藏的视频。</p>}
      {items.length > 0 && <ul className="divide-y divide-zinc-800 rounded-xl border border-zinc-800">
        {items.map(({ video, savedAt }) => <li key={video.videoId} className="flex flex-wrap items-center justify-between gap-2 p-3 sm:px-4">
          <Link to={buildVideoWatchPath(video.videoId)} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg hover:bg-zinc-900">
            <IoPlayOutline className="shrink-0 text-xl" aria-hidden />
            <span className="min-w-0 py-1">
              <span className="block break-words font-semibold">{video.title}</span>
              <time className="text-xs text-zinc-400" dateTime={savedAt}>{new Date(savedAt).toLocaleDateString('zh-CN')}</time>
            </span>
          </Link>
          <button type="button" aria-label={`取消收藏 ${video.title}`} disabled={loading || Boolean(removing)}
            className="rounded-md px-2 py-2 text-sm text-zinc-300 hover:underline disabled:opacity-40"
            onClick={() => void removeBookmark(video.videoId)}>取消收藏</button>
        </li>)}
      </ul>}
      {loading ? <p role="status" className="text-sm text-zinc-300">正在读取收藏…</p> : cursor && !failure && <button type="button"
        disabled={Boolean(removing)} onClick={() => void load(cursor)}
        className="rounded-lg border border-zinc-700 px-4 py-2 text-sm font-semibold">加载更多</button>}
    </div>
  </main>
}

