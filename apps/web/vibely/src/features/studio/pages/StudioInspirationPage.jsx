import React, { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { IoBookmark, IoBookmarkOutline, IoHeartOutline, IoImagesOutline, IoPlayOutline } from 'react-icons/io5'
import { StudioLayout } from '@/features/studio/components/StudioLayout.jsx'
import { studioApi } from '@/features/studio/api/studioApi.js'
import { useAuth } from '@/features/auth/hooks/useAuth.js'
import { buildVideoWatchPath } from '@/features/post/utils/videoPublicId.js'
import { useTheme } from '@/shared/theme/ThemeContext.jsx'

const number = new Intl.NumberFormat('zh-CN')
const tabs = [
  ['trending', '热门作品'],
  ['topics', '热门话题'],
  ['saved', '已收藏'],
]

function WorkCard({ row, busy, onSave, panel, muted }) {
  const { video, saved } = row
  return <article className={panel + ' relative min-w-0 overflow-hidden'} aria-label={video.title}>
    <Link to={buildVideoWatchPath(video.videoId)} className="block">
      <div className="relative grid aspect-[3/4] place-items-center overflow-hidden bg-zinc-900 text-zinc-400">
        {video.coverUrl
          ? <img src={video.coverUrl} alt="" loading="lazy" className="size-full object-cover"
            onError={event => { event.currentTarget.hidden = true }} />
          : video.mediaKind === 'PHOTO' ? <IoImagesOutline className="text-3xl" aria-hidden /> : <IoPlayOutline className="text-3xl" aria-hidden />}
      </div>
      <div className="p-3">
        <p className="line-clamp-2 text-sm font-semibold leading-snug">{video.title}</p>
        <p className={muted + ' mt-1 truncate text-xs'}>@{video.authorUsername}</p>
        <p className={muted + ' mt-1.5 flex items-center gap-1 text-xs'}>
          <IoHeartOutline aria-hidden />{number.format(video.likeCount)}<span className="sr-only">个赞</span>
        </p>
      </div>
    </Link>
    <button type="button" aria-label={(saved ? '取消收藏 ' : '收藏 ') + video.title} aria-pressed={saved}
      disabled={busy} onClick={() => onSave(row)}
      className="absolute right-2 top-2 grid size-9 place-items-center rounded-full bg-black/70 text-lg text-white hover:bg-black disabled:opacity-60">
      {saved ? <IoBookmark className="text-rose-300" aria-hidden /> : <IoBookmarkOutline aria-hidden />}
    </button>
  </article>
}

export function StudioInspirationPage() {
  const { token } = useAuth()
  const { resolved } = useTheme()
  const [params, setParams] = useSearchParams()
  const raw = params.get('tab')
  const tab = raw === 'saved' ? 'saved' : raw === 'topics' || raw === 'recommended' ? 'topics' : 'trending'
  const topic = params.get('topic') || (params.get('category') !== 'all' ? params.get('category') : '') || ''
  const [view, setView] = useState(null)
  const [refresh, setRefresh] = useState(0)
  const [failure, setFailure] = useState('')
  const [saving, setSaving] = useState(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const inFlight = useRef(null)
  const current = view?.tab === tab && view.token === token && view.refresh === refresh ? view : null
  const light = resolved === 'light'
  const panel = 'rounded-xl border ' + (light ? 'border-slate-200 bg-white' : 'border-zinc-800 bg-zinc-900/60')
  const muted = light ? 'text-slate-600' : 'text-zinc-400'
  const control = 'rounded-lg border px-3 py-2 text-sm font-semibold hover:border-rose-500 disabled:opacity-50 '
    + (light ? 'border-slate-300' : 'border-zinc-700')

  useEffect(() => { document.title = '创作灵感 · MediaFlow Studio' }, [])

  useEffect(() => {
    const controller = new AbortController()
    setFailure('')
    setLoadingMore(false)
    const fetching = tab === 'saved'
      ? studioApi.getStudioInspirationSaved(token, null, controller.signal).then(page => ({
          works: page.items.map(({ video }) => ({ video, saved: true })), cursor: page.nextCursor,
        }))
      : studioApi.getStudioInspiration(token, controller.signal)
    fetching.then(result => {
      if (!controller.signal.aborted) setView({ ...result, tab, token, refresh })
    }).catch(() => {
      if (!controller.signal.aborted) setView({ tab, token, refresh, error: '暂时无法读取创作灵感，请重试。' })
    })
    return () => {
      controller.abort()
      inFlight.current?.abort()
      inFlight.current = null
    }
  }, [tab, token, refresh])

  async function loadMore() {
    if (inFlight.current || !current?.cursor) return
    const controller = new AbortController()
    inFlight.current = controller
    setLoadingMore(true)
    setFailure('')
    try {
      const page = await studioApi.getStudioInspirationSaved(token, current.cursor, controller.signal)
      if (controller.signal.aborted) return
      setView(previous => {
        if (previous?.tab !== tab || previous.token !== token || previous.cursor !== current.cursor) return previous
        const known = new Set(previous.works.map(row => row.video.videoId))
        const additions = page.items.filter(({ video }) => !known.has(video.videoId)).map(({ video }) => ({ video, saved: true }))
        return { ...previous, cursor: page.nextCursor, works: [...previous.works, ...additions] }
      })
    } catch {
      if (!controller.signal.aborted) setFailure('暂时无法加载更多收藏。')
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null
        setLoadingMore(false)
      }
    }
  }

  async function save(row) {
    if (saving) return
    const id = row.video.videoId
    setSaving(id)
    setFailure('')
    try {
      await studioApi.setStudioInspirationBookmark(token, id, !row.saved)
      setView(previous => {
        if (previous?.token !== token || !previous.works) return previous
        return { ...previous, works: previous.works.flatMap(candidate => {
          if (candidate.video.videoId !== id) return [candidate]
          return previous.tab === 'saved' && row.saved ? [] : [{ ...candidate, saved: !row.saved }]
        }) }
      })
    } catch (error) {
      if (error.status === 404) {
        setView(previous => previous?.token === token && previous.works
          ? { ...previous, works: previous.works.filter(candidate => candidate.video.videoId !== id) }
          : previous)
      }
      setFailure(error.status === 404 ? '该作品已不可访问。' : '暂时无法更新收藏，请重试。')
    } finally {
      setSaving(null)
    }
  }

  const tags = tab === 'trending'
    ? [...new Set((current?.works ?? []).flatMap(item => item.video.tags ?? []))].sort((left, right) => left.localeCompare(right, 'zh-CN'))
    : []
  const works = (current?.works ?? []).filter(({ video }) => tab !== 'trending' || !topic || video.tags?.includes(topic))
  const topics = current?.topics ?? []
  return <StudioLayout active="inspiration" title="创作灵感">
    <div className="space-y-5 pb-6">
      <nav aria-label="创作灵感分类" className="flex flex-wrap items-center gap-2">
        {tabs.map(([id, label]) => <button key={id} type="button" aria-pressed={id === tab} disabled={Boolean(saving)}
          className={control + (id === tab ? ' border-rose-500 text-rose-500' : '')}
          onClick={() => setParams(id === 'trending' ? {} : { tab: id })}>{label}</button>)}
      </nav>
      {tab === 'trending' && current && !current.error && <div className="flex flex-wrap items-center justify-between gap-3">
        <p className={muted + ' text-sm'}>近七天公开作品热榜</p>
        <label className="flex items-center gap-2 text-sm">按话题筛选
          <select value={topic} onChange={event => setParams(event.target.value ? { topic: event.target.value } : {})}
            className={control + (light ? ' bg-white' : ' bg-zinc-900')}>
            <option value="">全部话题</option>
            {topic && !tags.includes(topic) && <option value={topic}>#{topic}</option>}
            {tags.map(tag => <option key={tag} value={tag}>#{tag}</option>)}
          </select>
        </label>
      </div>}
      {!current && <p role="status" className={muted}>正在读取创作灵感…</p>}
      {current?.error && <div role="alert" className="flex items-center gap-3 text-sm">
        <span>{current.error}</span>
        <button className={control} type="button" onClick={() => setRefresh(value => value + 1)}>重试</button>
      </div>}
      {failure && <p role="alert" className="text-sm text-rose-500">{failure}</p>}
      {current && !current.error && (tab === 'topics'
        ? <section aria-labelledby="inspiration-topics">
            <h2 id="inspiration-topics" className={muted + ' mb-3 text-sm font-medium'}>按公开作品数排序</h2>
            {topics.length ? <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {topics.map(({ tag, videoCount }) => <li key={tag}>
                <Link className={panel + ' flex items-center justify-between gap-3 p-3 hover:border-rose-500'}
                  to={'/tag/' + encodeURIComponent(tag)}>
                  <strong className="break-all">#{tag}</strong>
                  <span className={muted + ' shrink-0 text-xs'}>{number.format(videoCount)} 条作品</span>
                </Link>
              </li>)}
            </ul> : <p className={muted}>还没有公开话题。</p>}
          </section>
        : works.length
          ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
              {works.map(row => <WorkCard key={row.video.videoId} row={row} busy={Boolean(saving)}
                onSave={save} panel={panel} muted={muted} />)}
            </div>
          : <p className={muted}>{tab === 'saved' ? '还没有收藏的作品。' : topic ? '当前热榜没有这个话题的作品。' : '热榜暂时没有公开作品。'}</p>)}
      {tab === 'saved' && current?.cursor && <button type="button" className={control}
        onClick={() => void loadMore()} disabled={loadingMore}>{loadingMore ? '正在加载…' : '加载更多'}</button>}
    </div>
  </StudioLayout>
}
