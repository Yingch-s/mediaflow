import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, request, type FeedPage, type FeedVideo, type PlaybackLink } from './api'
import './watch.css'

function WatchPlayer({ item }: { item: FeedVideo }) {
  const video = useRef<HTMLVideoElement>(null)
  const position = useRef(0)
  const selectedAt = useRef(performance.now())
  const measured = useRef(false)
  const [generation, setGeneration] = useState(0)
  const [link, setLink] = useState<PlaybackLink>()
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    request<PlaybackLink>(`/feed/${item.videoId}/playback`, { signal: controller.signal })
      .then(setLink)
      .catch((failure) => {
        if (controller.signal.aborted) return
        setError(failure instanceof ApiError && failure.status === 404
          ? '这条视频已撤回。' : '暂时无法获取播放地址。')
      })
    return () => controller.abort()
  }, [item.videoId, generation])

  const firstFrame = useCallback(() => {
    if (measured.current) return
    measured.current = true
    performance.measure('mediaflow:watch:first-frame', { start: selectedAt.current, detail: item.videoId })
  }, [item.videoId])

  useEffect(() => {
    const player = video.current
    if (!link || !player || typeof player.requestVideoFrameCallback !== 'function') return
    const callback = player.requestVideoFrameCallback(firstFrame)
    return () => player.cancelVideoFrameCallback(callback)
  }, [link, firstFrame])

  function refreshPlayback() {
    position.current = video.current?.currentTime ?? position.current
    setError('')
    setLink(undefined)
    setGeneration((current) => current + 1)
  }

  return <>
    {link && <video ref={video} src={link.playbackUrl} muted playsInline autoPlay controls preload="metadata"
      aria-label={`播放 ${item.title}`}
      onLoadedMetadata={(event) => {
        if (position.current > 0 && position.current < event.currentTarget.duration) {
          event.currentTarget.currentTime = position.current
        }
      }}
      onPlaying={(event) => {
        if (typeof event.currentTarget.requestVideoFrameCallback !== 'function') firstFrame()
      }}
      onSeeking={() => { if (Date.parse(link.expiresAt) <= Date.now()) refreshPlayback() }}
      onError={() => {
        if (Date.parse(link.expiresAt) <= Date.now() + 1000) refreshPlayback()
        else setError('视频暂时无法播放。')
      }} />}
    {!link && !error && <div className="watch-message" role="status">正在加载视频…</div>}
    {error && <div className="watch-message" role="alert">
      <span>{error}</span>
      <button className="button secondary" type="button" onClick={refreshPlayback}>重试播放</button>
    </div>}
  </>
}

export function WatchPage({ brand }: { brand: ReactNode }) {
  const [items, setItems] = useState<FeedVideo[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const track = useRef<HTMLDivElement>(null)
  const pending = useRef<AbortController | null>(null)

  const load = useCallback((after: string | null = null) => {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setLoading(true)
    setError('')
    const query = new URLSearchParams({ limit: '20' })
    if (after) query.set('cursor', after)
    request<FeedPage>(`/feed?${query}`, { signal: controller.signal })
      .then((page) => {
        if (controller.signal.aborted) return
        setItems((current) => {
          if (!after) return page.items
          const seen = new Set(current.map((item) => item.videoId))
          return [...current, ...page.items.filter((item) => !seen.has(item.videoId))]
        })
        setCursor(page.nextCursor)
      })
      .catch(() => { if (!controller.signal.aborted) setError('暂时无法读取视频列表。') })
      .finally(() => {
        if (controller.signal.aborted) return
        pending.current = null
        setLoading(false)
      })
  }, [])

  useEffect(() => {
    load()
    return () => { pending.current?.abort(); pending.current = null }
  }, [load])

  useEffect(() => {
    if (!track.current || !items.length) return
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.find((entry) => entry.isIntersecting && entry.intersectionRatio >= .6)
      if (visible) setActive(Number((visible.target as HTMLElement).dataset.index))
    }, { root: track.current, threshold: .6 })
    track.current.querySelectorAll('.watch-slide').forEach((slide) => observer.observe(slide))
    return () => observer.disconnect()
  }, [items])

  useEffect(() => {
    if (cursor && active >= items.length - 2 && !loading && !error) load(cursor)
  }, [active, cursor, error, items.length, load, loading])

  function goTo(index: number) {
    track.current?.children.item(index)?.scrollIntoView({ block: 'start' })
  }

  return <main className="watch-shell">
    <header className="watch-header">
      <Link className="watch-brand" to="/watch" aria-label="MediaFlow 观看页">{brand}</Link>
      <h1>最新发布</h1>
      <Link className="button watch-studio-link" to="/studio/videos">创作者工作台</Link>
    </header>
    {items.length === 0 && <div className="watch-empty">
      {loading ? <p role="status">正在加载视频…</p>
        : error ? <><p role="alert">{error}</p><button className="button secondary" onClick={() => load()}>重试</button></>
          : <p>还没有发布的视频。</p>}
    </div>}
    <div ref={track} className="watch-track" aria-label="短视频列表" tabIndex={items.length ? 0 : undefined}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          goTo(active + (event.key === 'ArrowDown' ? 1 : -1))
        }
      }}>
      {items.map((item, index) => <article className="watch-slide" data-index={index} key={item.videoId}>
        <div className="watch-card">
          <div className="watch-media">{active === index && <WatchPlayer item={item} />}</div>
          <h2>{item.title}</h2>
        </div>
      </article>)}
    </div>
    {items.length > 0 && <nav className="watch-navigation" aria-label="切换视频">
      <button className="button watch-studio-link" disabled={active === 0} onClick={() => goTo(active - 1)}>上一条</button>
      <button className="button watch-studio-link" disabled={active >= items.length - 1}
        onClick={() => goTo(active + 1)}>下一条</button>
      {error && <button className="button secondary" onClick={() => load(cursor)}>重试加载</button>}
    </nav>}
  </main>
}
