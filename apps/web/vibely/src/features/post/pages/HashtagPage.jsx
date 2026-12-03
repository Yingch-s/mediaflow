import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useParams } from 'react-router-dom'
import { apiClient } from '@/shared/api/client'
import { Sidebar } from '@/shared/components/Sidebar'
import { handleSidebarMenuSelect } from '@/shared/utils/sidebarNavigation.js'
import { buildMainSidebarMenuItems } from '@/shared/utils/mainSidebarMenuItems.js'
import { DEFAULT_COVER, SoundGridVideoCard } from '@/features/post/pages/SoundPage.jsx'
import { useAuth } from '@/features/auth/hooks/useAuth'
import { Seo } from '@/shared/seo/Seo.jsx'

function normalizeHashtag(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/^#/, '')
}

export function HashtagPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { token, user, logout } = useAuth()
  const { tag } = useParams()
  const hashtag = useMemo(() => normalizeHashtag(tag), [tag])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [items, setItems] = useState([])
  const [cursor, setCursor] = useState(null)
  const [postCount, setPostCount] = useState(0)
  const current = useRef(null)
  const [hashtagGridPlayingId, setHashtagGridPlayingId] = useState(null)

  const menuItems = useMemo(() => buildMainSidebarMenuItems(token), [token])

  const handleSelectMenu = (id) => {
    handleSidebarMenuSelect(navigate, id, {
      token,
      profilePath: token ? '/profile' : undefined,
    })
  }

  const load = useCallback(async (after = null) => {
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    if (!after) {
      setItems([])
      setCursor(null)
      setPostCount(0)
    }
    setLoading(true)
    setError('')
    try {
      const result = await apiClient.getVideosByHashtag(hashtag, { size: 24, cursor: after, signal: controller.signal })
      if (controller.signal.aborted) return
      setItems((previous) => after ? [...previous, ...result.items] : result.items)
      setCursor(result.nextCursor)
      setPostCount(result.videoCount)
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure?.status === 400 ? '话题格式无效。' : '暂时无法读取话题作品。')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [hashtag])

  useEffect(() => {
    void load()
    return () => current.current?.abort()
  }, [load])

  const heroVideo = useMemo(() => {
    return String(items[0]?.videoUrl ?? '').trim()
  }, [items])

  const cover = useMemo(() => {
    const thumb = String(items[0]?.thumbnailUrl ?? '').trim()
    if (thumb) return thumb
    const avatar = String(items[0]?.authorAvatarUrl ?? items[0]?.avatarUrl ?? '').trim()
    if (avatar) return avatar
    return DEFAULT_COVER
  }, [items])

  const hashtagTitle = hashtag
    ? t('hashtagPage.pageTitleWithTag', { tag: hashtag })
    : t('hashtagPage.pageTitle')
  const hashtagDescription = hashtag
    ? t('hashtagPage.seoDescription', { tag: hashtag })
    : t('hashtagPage.seoDescriptionGuest')
  const hashtagCanonical = hashtag ? `/tag/${encodeURIComponent(hashtag)}` : '/foryou'

  const hashtagVideoIds = useMemo(
    () => items.map((video) => video?.publicId).filter(Boolean),
    [items],
  )

  useEffect(() => {
    setHashtagGridPlayingId((prev) => {
      if (prev != null && hashtagVideoIds.includes(prev)) {
        return prev
      }
      return null
    })
  }, [hashtagVideoIds])

  const focusHashtagGridVideo = React.useCallback((publicId) => {
    if (publicId == null) return
    setHashtagGridPlayingId(publicId)
  }, [])

  return (
    <section className="flex h-dvh max-h-dvh min-h-0 bg-black text-zinc-100">
      <Seo
        title={hashtagTitle}
        description={hashtagDescription}
        canonical={hashtagCanonical}
        image={cover}
      />
      <Sidebar
        menuItems={menuItems}
        activeMenu={null}
        onSelectMenu={handleSelectMenu}
        token={token}
        user={user}
        onLogout={token ? logout : undefined}
      />

      <div className="scrollbar-none min-w-0 flex-1 overflow-y-auto overscroll-y-contain">
        <div className="relative overflow-hidden border-b border-zinc-800/90">
          {heroVideo ? (
            <video
              src={heroVideo}
              poster={cover}
              muted
              autoPlay
              loop
              playsInline
              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-25 blur-xl"
            />
          ) : cover !== DEFAULT_COVER ? (
            <img
              src={cover}
              alt=""
              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20 blur-xl"
            />
          ) : null}
          <div className="absolute inset-0 bg-linear-to-b from-black/70 via-black/75 to-black" />
          <div className="relative mx-auto w-full max-w-[1240px] px-6 py-5">
            <header className="mt-2 flex flex-wrap items-start gap-4">
              <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-zinc-900 ring-1 ring-zinc-700">
                <span className="text-[56px] font-light leading-none text-zinc-300">#</span>
              </div>
              <div className="min-w-0 flex-1">
                <h1 className="line-clamp-2 text-[clamp(22px,3.2vw,42px)] font-extrabold leading-[1.08] tracking-tight">
                  #{hashtag || 'hashtag'}
                </h1>
                <p className="mt-1 text-xs text-zinc-400">
                  {postCount} 条公开作品
                </p>
              </div>
            </header>
          </div>
        </div>

        <div className="mx-auto w-full max-w-[1240px] px-6 py-6">
          <section>
            {loading && items.length === 0 ? <p className="text-zinc-400">正在加载作品…</p> : null}
            {error ? <p role="alert" className="text-red-400">{error}</p> : null}
            {!loading && !error && items.length === 0 ? (
              <p className="text-zinc-500">这个话题暂时没有公开作品。</p>
            ) : null}
            {items.length > 0 ? (
              <div className="grid grid-cols-3 gap-x-3 gap-y-4 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
                {items.map((video) => (
                  <SoundGridVideoCard
                    key={String(video.publicId)}
                    video={video}
                    coverFallback={cover}
                    wideSource={false}
                    soundPageHref={null}
                    soundOwnerVibelyId=""
                    narrowWidthClass="max-w-none"
                  playing={video.publicId === hashtagGridPlayingId}
                  onHoverPreview={focusHashtagGridVideo}
                  openState={{
                    mediaFlowSource: 'topic',
                    viewTrafficSource: 'search',
                    ...(hashtag ? { viewSearchQuery: `#${hashtag}` } : {}),
                  }}
                  />
                ))}
              </div>
            ) : null}
            {cursor && <button type="button" disabled={loading} onClick={() => void load(cursor)}
              className="mt-5 rounded-md border border-zinc-700 px-4 py-2 text-sm disabled:opacity-50">
              {loading ? '正在加载…' : '加载更多作品'}
            </button>}
          </section>
        </div>
      </div>
    </section>
  )
}
