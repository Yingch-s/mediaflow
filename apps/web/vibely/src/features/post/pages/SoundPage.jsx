import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { BiDotsVerticalRounded } from 'react-icons/bi'
import {
  IoArrowRedo,
  IoEllipsisHorizontal,
  IoHeartOutline,
  IoMusicalNotes,
  IoPause,
  IoPlay,
} from 'react-icons/io5'
import { LuFlag } from 'react-icons/lu'
import Hls from 'hls.js'
import { apiClient } from '@/shared/api/client'
import { useAuth } from '@/features/auth/hooks/useAuth'
import { redirectGuestToLogin } from '@/features/auth/utils/guestAuthGate.js'
import { isHlsPlaybackUrl, resolveFeedPlaybackUrl } from '@/features/feed/utils/feedPlayback.js'
import {
  isVideoPublicId,
  normalizeVideoPublicId,
} from '@/features/post/utils/videoPublicId.js'
import { localizeAudioTitle } from '@/features/post/utils/localizeAudioTitle.js'
import { VideoShareModal } from '@/features/post/components/VideoShareModal'
import { VideoLocationBadge } from '@/features/post/components/VideoLocationBadge.jsx'
import { FeedReportModal } from '@/features/report'
import { Sidebar } from '@/shared/components/Sidebar'
import { handleSidebarMenuSelect } from '@/shared/utils/sidebarNavigation.js'
import { buildMainSidebarMenuItems } from '@/shared/utils/mainSidebarMenuItems.js'
import {
  isMobileFeedLayout,
  MobileFeedBottomNav,
} from '@/features/feed/components/MobileFeedShell.jsx'

export const DEFAULT_COVER = '/images/users/default-avatar.jpeg'

function resolveGridAuthorAvatar(video) {
  const raw = video?.authorAvatarUrl ?? video?.avatarUrl
  if (raw != null && String(raw).trim()) return String(raw).trim()
  return DEFAULT_COVER
}

function soundProfilePath(username) {
  const raw = String(username ?? 'vibely')
    .trim()
    .replace(/^@/, '')
  return raw ? `/@${encodeURIComponent(raw)}` : ''
}

function resolveAuthorDisplayName(video) {
  const name = String(video?.authorDisplayName ?? '').trim()
  if (name) return name
  const u = String(video?.authorUsername ?? '')
    .trim()
    .replace(/^@/, '')
  return u || 'Vibely'
}

function hashtagPagePath(token) {
  const raw = String(token ?? '')
    .trim()
    .replace(/^#/, '')
  return raw ? `/tag/${encodeURIComponent(raw)}` : '/foryou'
}

function renderCaptionWithHashtags(text) {
  const s = String(text ?? '')
  if (!s) return null
  const parts = s.split(/([#@][^\s#@]+)/g)
  return parts.map((part, i) => {
    if (/^#[^\s#@]+$/.test(part)) {
      return (
        <Link
          key={i}
          to={hashtagPagePath(part)}
          onClick={(e) => e.stopPropagation()}
          className="font-semibold text-sky-400 transition hover:text-sky-300 hover:underline"
        >
          {part}
        </Link>
      )
    }
    if (/^@[^\s#@]+$/.test(part)) {
      return (
        <Link
          key={i}
          to={`/@${encodeURIComponent(part.slice(1))}`}
          onClick={(e) => e.stopPropagation()}
          className="font-semibold text-sky-400 transition hover:text-sky-300 hover:underline"
        >
          {part}
        </Link>
      )
    }
    return <React.Fragment key={i}>{part}</React.Fragment>
  })
}

/** Popover bên cạnh thẻ — không nút; đóng khi mouseleave vùng thẻ (kèm cầu nối hover). */
function SoundVideoDetailPopover({
  video,
  formatCount,
  soundPageHref,
  soundOwnerVibelyId,
  side = 'right',
}) {
  const { t } = useTranslation()
  if (!video) return null
  const rawUser = String(video.authorUsername ?? 'vibely')
    .trim()
    .replace(/^@/, '')
  const ownerId = String(soundOwnerVibelyId ?? '')
    .trim()
    .replace(/^@/, '')
  const soundLine = localizeAudioTitle(ownerId ? null : video.audioTitle, t, {
    name: ownerId || rawUser,
    key: 'upload.originalAudio',
  })
  const avatar = resolveGridAuthorAvatar(video)
  const caption =
    String(video.description ?? '').trim() || String(video.title ?? '').trim()
  const profile = soundProfilePath(rawUser)

  return (
    <div
      role="dialog"
      aria-label={t('common.videoDetails', { defaultValue: 'Video details' })}
      className={`vibely-sound-video-popover pointer-events-auto relative z-[80] w-[min(400px,calc(100vw-2rem))] max-w-[400px] rounded-xl border border-white/12 bg-[#1f1f1f] p-5 text-left shadow-2xl ring-1 ring-black/40 ${
        side === 'left'
          ? 'vibely-sound-video-popover--left'
          : 'vibely-sound-video-popover--right'
      }`}
    >
      {profile ? (
        <Link
          to={profile}
          className="-m-1 flex items-start gap-3 rounded-lg p-1 transition hover:bg-white/[0.07] focus:outline-none focus-visible:ring-2 focus-visible:ring-white/35"
          aria-label={`Hồ sơ ${rawUser}`}
        >
          <img
            src={avatar}
            alt=""
            className="h-10 w-10 shrink-0 rounded-full border border-white/12 object-cover"
            referrerPolicy="no-referrer"
          />
          <div className="min-w-0 flex-1 pt-1">
            <p className="truncate text-[15px] font-bold leading-tight text-white">
              {rawUser}
            </p>
            <p className="mt-0.5 truncate text-[12px] text-zinc-400">
              {resolveAuthorDisplayName(video)}
            </p>
          </div>
        </Link>
      ) : (
        <div className="flex items-start gap-3">
          <img
            src={avatar}
            alt=""
            className="h-10 w-10 shrink-0 rounded-full border border-white/12 object-cover"
            referrerPolicy="no-referrer"
          />
          <div className="min-w-0 flex-1 pt-1">
            <p className="truncate text-[15px] font-bold leading-tight text-white">
              {rawUser}
            </p>
            <p className="mt-0.5 truncate text-[12px] text-zinc-400">
              {resolveAuthorDisplayName(video)}
            </p>
          </div>
        </div>
      )}
      {caption ? (
        <p className="mt-3 text-[13px] leading-snug text-white/95">
          {renderCaptionWithHashtags(caption)}
        </p>
      ) : null}
      <div className="mt-2.5 flex items-start gap-2 text-[13px] text-zinc-200">
        <IoMusicalNotes
          className="mt-0.5 shrink-0 text-lg text-zinc-500"
          aria-hidden
        />
        {soundPageHref ? (
          <Link
            to={soundPageHref}
            className="min-w-0 leading-snug text-sky-400 transition hover:text-sky-300 hover:underline"
          >
            {soundLine}
          </Link>
        ) : (
          <span className="min-w-0 leading-snug">{soundLine}</span>
        )}
      </div>
      <div className="mt-4 grid grid-cols-3 divide-x divide-white/10 border-t border-white/10 pt-3 text-center">
        <div>
          <p className="text-[15px] font-bold tabular-nums text-white">
            {formatCount(video.likeCount)}
          </p>
          <p className="mt-0.5 text-[11px] text-zinc-500">Thích</p>
        </div>
        <div>
          <p className="text-[15px] font-bold tabular-nums text-white">
            {formatCount(video.commentCount)}
          </p>
          <p className="mt-0.5 text-[11px] text-zinc-500">Bình luận</p>
        </div>
        <div>
          <p className="text-[15px] font-bold tabular-nums text-white">
            {formatCount(video.shareCount)}
          </p>
          <p className="mt-0.5 text-[11px] text-zinc-500">Chia sẻ</p>
        </div>
      </div>
    </div>
  )
}

function parseSourceVideoPublicId(raw) {
  return normalizeVideoPublicId(raw)
}

function formatCompactCount(value) {
  const count = Number(value ?? 0)
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (count >= 1_000) return `${(count / 1_000).toFixed(1).replace(/\.0$/, '')}K`
  return String(count)
}

/** Preview card: chỉ phát khi `playing`; rời chuột không tự reset, chỉ đổi khi hover ô khác. */
function SoundGridMedia({
  item: video,
  playing = false,
  coverFallback,
}) {
  const videoRef = useRef(null)
  const hlsRef = useRef(null)
  const playbackUrl = resolveFeedPlaybackUrl(video)
  const thumb = String(video?.thumbnailUrl ?? '').trim()
  const poster = thumb || coverFallback || DEFAULT_COVER
  const [videoReady, setVideoReady] = useState(false)

  useEffect(() => {
    if (!playing) {
      setVideoReady(false)
    }
  }, [playing, playbackUrl])

  useEffect(() => {
    const el = videoRef.current
    if (!el || !playbackUrl || !playing) return undefined

    let cancelled = false
    const destroyHls = () => {
      if (hlsRef.current) {
        try {
          hlsRef.current.destroy()
        } catch {
          /* noop */
        }
        hlsRef.current = null
      }
    }

    const tryPlay = () => {
      if (cancelled) return
      const playback = el.play()
      if (playback?.catch) playback.catch(() => {})
    }

    const markReady = () => {
      if (!cancelled) setVideoReady(true)
    }

    if (isHlsPlaybackUrl(playbackUrl)) {
      if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          maxBufferLength: 8,
          maxMaxBufferLength: 12,
          backBufferLength: 0,
        })
        hlsRef.current = hls
        hls.loadSource(playbackUrl)
        hls.attachMedia(el)
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          markReady()
          tryPlay()
        })
        return () => {
          cancelled = true
          destroyHls()
          try {
            el.pause()
            el.removeAttribute('src')
            el.load()
          } catch {
            /* noop */
          }
        }
      }
      if (el.canPlayType('application/vnd.apple.mpegurl')) {
        el.src = playbackUrl
        el.addEventListener('canplay', markReady)
        tryPlay()
        return () => {
          cancelled = true
          el.removeEventListener('canplay', markReady)
          try {
            el.pause()
            el.removeAttribute('src')
            el.load()
          } catch {
            /* noop */
          }
        }
      }
    }

    el.src = playbackUrl
    el.addEventListener('loadeddata', markReady)
    el.addEventListener('canplay', markReady)
    tryPlay()
    return () => {
      cancelled = true
      destroyHls()
      el.removeEventListener('loadeddata', markReady)
      el.removeEventListener('canplay', markReady)
      try {
        el.pause()
        el.removeAttribute('src')
        el.load()
      } catch {
        /* noop */
      }
    }
  }, [playing, playbackUrl])

  const thumbNode = (
    <img
      src={poster}
      alt=""
      loading="lazy"
      className="h-full w-full object-cover"
      referrerPolicy="no-referrer"
      onError={(e) => {
        e.currentTarget.src = DEFAULT_COVER
      }}
    />
  )

  if (playbackUrl && playing) {
    return (
      <>
        {!videoReady ? <div className="absolute inset-0">{thumbNode}</div> : null}
        <video
          ref={videoRef}
          poster={poster || undefined}
          muted
          loop
          playsInline
          preload="none"
          className="h-full w-full object-cover"
        />
      </>
    )
  }

  return thumbNode
}

/** Thumbnail + VibelyID trên video; mô tả + ⋮ (hover mô tả hiện nút); popover mở khi hover/bấm ⋮.
 *  `variant="explore"`: TimTok-style — tim + số trong thumbnail, avatar + tên tài khoản phía dưới.
 */
export function SoundGridVideoCard({
  video,
  coverFallback,
  wideSource,
  soundPageHref,
  soundOwnerVibelyId,
  narrowWidthClass = 'max-w-[96px]',
  playing = false,
  onHoverPreview,
  openTo = '/foryou',
  openState,
  variant = 'sound',
}) {
  const isExplore = variant === 'explore'
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [popoverSide, setPopoverSide] = useState('right')
  const cardRef = useRef(null)
  const triggerRef = useRef(null)
  const [popoverAnchorTop, setPopoverAnchorTop] = useState(null)
  const [popoverAnchorLeft, setPopoverAnchorLeft] = useState(null)
  const [popoverAnchorRight, setPopoverAnchorRight] = useState(null)
  const closeTimerRef = useRef(null)

  const clearCloseTimer = React.useCallback(() => {
    if (closeTimerRef.current != null) {
      globalThis.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const scheduleClosePopover = React.useCallback(() => {
    clearCloseTimer()
    closeTimerRef.current = globalThis.setTimeout(() => {
      setPopoverOpen(false)
      closeTimerRef.current = null
    }, 120)
  }, [clearCloseTimer])

  const updatePopoverSide = React.useCallback(() => {
    const cardRect = cardRef.current?.getBoundingClientRect()
    const triggerRect = triggerRef.current?.getBoundingClientRect()
    if (!cardRect || !triggerRect) return
    const popoverGapPx = 4
    const viewportWidth =
      globalThis.window?.innerWidth ?? document.documentElement.clientWidth ?? 0
    const estimatedPopoverWidth = Math.min(416, Math.max(viewportWidth - 24, 0))
    const roomRight = viewportWidth - triggerRect.right
    const roomLeft = triggerRect.left
    const anchorTop = triggerRect.top - cardRect.top + triggerRect.height / 2

    setPopoverAnchorTop(anchorTop)
    setPopoverAnchorLeft(triggerRect.right - cardRect.left + popoverGapPx)
    setPopoverAnchorRight(cardRect.right - triggerRect.left + popoverGapPx)

    if (roomRight >= estimatedPopoverWidth || roomRight >= roomLeft) {
      setPopoverSide('right')
      return
    }
    setPopoverSide('left')
  }, [])

  const openPopover = React.useCallback(() => {
    clearCloseTimer()
    updatePopoverSide()
    setPopoverOpen(true)
  }, [clearCloseTimer, updatePopoverSide])

  useEffect(() => {
    return () => clearCloseTimer()
  }, [clearCloseTimer])

  useEffect(() => {
    if (!popoverOpen || isExplore) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') setPopoverOpen(false)
    }
    const onResize = () => updatePopoverSide()
    updatePopoverSide()
    document.addEventListener('keydown', onKey)
    globalThis.window?.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('keydown', onKey)
      globalThis.window?.removeEventListener('resize', onResize)
    }
  }, [popoverOpen, updatePopoverSide, isExplore])

  const rawUser = String(video.authorUsername ?? 'vibely')
    .trim()
    .replace(/^@/, '')
  const displayName = resolveAuthorDisplayName(video)
  const profile = soundProfilePath(rawUser)
  const oneLine =
    String(video.description ?? '').trim() ||
    String(video.title ?? '').trim() ||
    '\u00A0'
  const overlayAvatar = resolveGridAuthorAvatar(video)
  const viewLabel = formatCompactCount(video?.viewCount ?? 0)

  const thumb = (
    <>
      <Link
        to={video.mediaflowPlayback ? `/watch/${encodeURIComponent(video.publicId)}` : openTo}
        state={{ focusVideoPublicId: video.publicId, ...openState }}
        className="absolute inset-0 z-0 block"
        onClick={video.mediaflowPlayback ? (event) => event.stopPropagation() : undefined}
        aria-label={video.mediaflowPlayback ? `播放 ${video.title}` : "Mở video trong feed"}
      />
      <div className="pointer-events-none relative z-[1] h-full w-full">
        <SoundGridMedia
          item={video}
          playing={playing}
          coverFallback={coverFallback}
        />
      </div>
      {isExplore ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] bg-linear-to-t from-black/70 via-black/20 to-transparent px-2.5 pb-2 pt-8">
          {video?.locationName ? (
            <div className="mb-1.5">
              <VideoLocationBadge name={video.locationName} size="sm" />
            </div>
          ) : null}
          {video.mediaflowPlayback ? <p className="truncate text-sm font-semibold text-white">{video.title}</p>
          : <div className="inline-flex items-center gap-1 text-[13px] font-semibold text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.85)]">
            <IoPlay className="text-[14px]" aria-hidden />
            <span>{viewLabel}</span>
          </div>}
        </div>
      ) : (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] bg-linear-to-t from-black/75 via-black/15 to-transparent px-2 pb-1.5 pt-5">
          <div className="pointer-events-auto inline-flex max-w-[calc(100%-4px)] items-center">
            {profile ? (
              <Link
                to={profile}
                onClick={(e) => e.stopPropagation()}
                className="inline-flex max-w-full items-center gap-1.5 transition hover:opacity-90"
                aria-label={`Hồ sơ ${rawUser}`}
              >
                <img
                  src={overlayAvatar}
                  alt=""
                  className="h-6 w-6 shrink-0 rounded-full object-cover shadow-[0_2px_10px_rgba(0,0,0,0.55)]"
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    e.currentTarget.src = DEFAULT_COVER
                  }}
                />
                <span className="truncate text-[11px] font-bold text-white [text-shadow:0_1px_4px_rgba(0,0,0,0.95),0_0_1px_rgba(0,0,0,0.8)]">
                  {rawUser}
                </span>
              </Link>
            ) : (
              <span className="inline-flex max-w-full items-center gap-1.5">
                <img
                  src={overlayAvatar}
                  alt=""
                  className="h-6 w-6 shrink-0 rounded-full object-cover shadow-[0_2px_10px_rgba(0,0,0,0.55)]"
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    e.currentTarget.src = DEFAULT_COVER
                  }}
                />
                <span className="truncate text-[11px] font-bold text-white [text-shadow:0_1px_4px_rgba(0,0,0,0.95),0_0_1px_rgba(0,0,0,0.8)]">
                  {rawUser}
                </span>
              </span>
            )}
          </div>
        </div>
      )}
    </>
  )

  const frameClass = wideSource
    ? 'vibely-keep-dark relative aspect-9/16 w-[min(200px,55vw)] overflow-hidden rounded-xl bg-zinc-900 ring-1 ring-zinc-800 transition hover:ring-zinc-600'
    : `vibely-keep-dark relative mx-auto aspect-9/16 w-full ${narrowWidthClass} overflow-hidden rounded-lg bg-zinc-900 ring-1 ring-zinc-800 transition hover:ring-zinc-600`

  const descRowClass = wideSource
    ? 'mt-2 w-[min(200px,55vw)]'
    : `mt-1.5 w-full ${narrowWidthClass} mx-auto`

  return (
    <div
      ref={cardRef}
      className={
        wideSource
          ? 'relative inline-flex max-w-full flex-col'
          : 'relative flex w-full flex-col'
      }
      onMouseEnter={() => {
        clearCloseTimer()
        if (video?.publicId != null) {
          onHoverPreview?.(video.publicId)
        }
      }}
      onMouseLeave={() => {
        if (!isExplore) scheduleClosePopover()
      }}
    >
      <div className={frameClass}>{thumb}</div>
      {isExplore ? (
        <div className={`${descRowClass} mt-2`}>
          {profile ? (
            <Link
              to={profile}
              onClick={(e) => e.stopPropagation()}
              className="flex min-w-0 items-center gap-1.5 transition hover:opacity-80"
              aria-label={`Hồ sơ ${displayName}`}
            >
              <img
                src={overlayAvatar}
                alt=""
                className="h-5 w-5 shrink-0 rounded-full object-cover ring-1 ring-black/10"
                referrerPolicy="no-referrer"
                onError={(e) => {
                  e.currentTarget.src = DEFAULT_COVER
                }}
              />
              <span className="min-w-0 flex-1 truncate text-[13px] font-semibold leading-tight text-zinc-100">
                {displayName}
              </span>
            </Link>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5">
              <img
                src={overlayAvatar}
                alt=""
                className="h-5 w-5 shrink-0 rounded-full object-cover ring-1 ring-black/10"
                referrerPolicy="no-referrer"
                onError={(e) => {
                  e.currentTarget.src = DEFAULT_COVER
                }}
              />
              <span className="min-w-0 flex-1 truncate text-[13px] font-semibold leading-tight text-zinc-100">
                {displayName}
              </span>
            </div>
          )}
        </div>
      ) : (
        <>
          <div
            className={`group/desc flex min-w-0 cursor-default items-start gap-0.5 rounded-md px-0.5 py-0.5 transition-colors hover:bg-white/[0.06] ${descRowClass}`}
          >
            <p className="line-clamp-1 flex-1 text-[11px] leading-snug text-zinc-400 group-hover/desc:text-zinc-200">
              {renderCaptionWithHashtags(oneLine)}
            </p>
            <button
              ref={triggerRef}
              type="button"
              aria-label="Chi tiết video"
              aria-expanded={popoverOpen}
              className="shrink-0 rounded-full p-0.5 text-lg text-zinc-300 opacity-0 transition-opacity hover:bg-white/10 hover:text-white group-hover/desc:opacity-100 group-focus-within/desc:opacity-100 focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
              onMouseEnter={(e) => {
                e.stopPropagation()
                openPopover()
              }}
              onFocus={() => openPopover()}
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                if (popoverOpen) {
                  setPopoverOpen(false)
                  return
                }
                openPopover()
              }}
            >
              <BiDotsVerticalRounded aria-hidden className="block h-[18px] w-[18px]" />
            </button>
          </div>
          {popoverOpen ? (
            <div
              className="pointer-events-auto absolute z-[68] -translate-y-1/2"
              style={{
                top: popoverAnchorTop ?? '50%',
                ...(popoverSide === 'left'
                  ? { right: popoverAnchorRight ?? undefined }
                  : { left: popoverAnchorLeft ?? undefined }),
              }}
              onMouseEnter={clearCloseTimer}
              onMouseLeave={scheduleClosePopover}
            >
              {popoverSide === 'left' ? (
                <SoundVideoDetailPopover
                  video={video}
                  formatCount={formatCompactCount}
                  soundPageHref={soundPageHref}
                  soundOwnerVibelyId={soundOwnerVibelyId}
                  side="left"
                />
              ) : (
                <SoundVideoDetailPopover
                  video={video}
                  formatCount={formatCompactCount}
                  soundPageHref={soundPageHref}
                  soundOwnerVibelyId={soundOwnerVibelyId}
                  side="right"
                />
              )}
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}

export function SoundPage() {
  const { t } = useTranslation()
  const { token, user, logout } = useAuth()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [mobileLayout, setMobileLayout] = useState(() => isMobileFeedLayout())
  const menuItems = useMemo(() => buildMainSidebarMenuItems(token), [token])
  const handleSelectMenu = (id) => {
    handleSidebarMenuSelect(navigate, id, {
      token,
      isLoggedIn: Boolean(token),
    })
  }

  const audioUrl = String(searchParams.get('audioUrl') ?? '').trim()
  const audioTitleFromQuery = String(searchParams.get('title') ?? '').trim()
  const creatorFromQuery = String(searchParams.get('creator') ?? '').trim()
  const creatorAvatarFromQuery = String(
    searchParams.get('creatorAvatar') ?? '',
  ).trim()
  const creatorUsernameFromQuery = String(
    searchParams.get('creatorUsername') ?? '',
  )
    .trim()
    .replace(/^@/, '')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [items, setItems] = useState([])
  const sourceVideoId = useMemo(
    () => parseSourceVideoPublicId(searchParams.get('sourceVideoId')),
    [searchParams],
  )
  const [sourceVideo, setSourceVideo] = useState(null)
  const [sourceLoading, setSourceLoading] = useState(false)
  const [sourceError, setSourceError] = useState('')
  const soundAudioRef = useRef(null)
  const soundMoreRef = useRef(null)
  const [soundPlaying, setSoundPlaying] = useState(false)
  const [soundProgress, setSoundProgress] = useState(0)
  const [soundGridPlayingId, setSoundGridPlayingId] = useState(null)
  const [shareModalOpen, setShareModalOpen] = useState(false)
  const [soundMoreOpen, setSoundMoreOpen] = useState(false)
  const [reportModalOpen, setReportModalOpen] = useState(false)

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)')
    const sync = () => setMobileLayout(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  useEffect(() => {
    const el = soundAudioRef.current
    if (!el) return undefined
    const onPlay = () => setSoundPlaying(true)
    const onPause = () => setSoundPlaying(false)
    const onEnded = () => {
      setSoundPlaying(false)
      setSoundProgress(0)
    }
    const onTime = () => {
      const dur = Number(el.duration)
      if (!Number.isFinite(dur) || dur <= 0) {
        setSoundProgress(0)
        return
      }
      setSoundProgress(Math.min(1, Math.max(0, el.currentTime / dur)))
    }
    el.addEventListener('play', onPlay)
    el.addEventListener('pause', onPause)
    el.addEventListener('ended', onEnded)
    el.addEventListener('timeupdate', onTime)
    return () => {
      el.removeEventListener('play', onPlay)
      el.removeEventListener('pause', onPause)
      el.removeEventListener('ended', onEnded)
      el.removeEventListener('timeupdate', onTime)
    }
  }, [audioUrl])

  useEffect(() => {
    const el = soundAudioRef.current
    if (!el) return
    el.pause()
    el.currentTime = 0
    setSoundPlaying(false)
    setSoundProgress(0)
  }, [audioUrl])

  useEffect(() => {
    return () => {
      soundAudioRef.current?.pause()
    }
  }, [])

  useEffect(() => {
    if (!soundMoreOpen) return undefined
    const onPointerDown = (event) => {
      if (soundMoreRef.current && !soundMoreRef.current.contains(event.target)) {
        setSoundMoreOpen(false)
      }
    }
    const onKey = (event) => {
      if (event.key === 'Escape') setSoundMoreOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [soundMoreOpen])

  useEffect(() => {
    if (sourceVideoId == null) {
      setSourceVideo(null)
      setSourceError('')
      setSourceLoading(false)
      return undefined
    }
    let cancelled = false
    setSourceLoading(true)
    setSourceError('')
    apiClient
      .getVideo(sourceVideoId, { token })
      .then((v) => {
        if (!cancelled) setSourceVideo(v)
      })
      .catch((e) => {
        if (!cancelled) {
          setSourceVideo(null)
          setSourceError(e?.message || 'Không tải được video gốc.')
        }
      })
      .finally(() => {
        if (!cancelled) setSourceLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [sourceVideoId, token])

  useEffect(() => {
    if (!audioUrl) return
    let cancelled = false
    setLoading(true)
    setError('')
    apiClient
      .getVideosBySound(audioUrl, { page: 0, size: 60 })
      .then((res) => {
        if (!cancelled) setItems(Array.isArray(res?.items) ? res.items : [])
      })
      .catch((e) => {
        if (!cancelled) setError(e?.message || 'Không tải được danh sách âm thanh.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [audioUrl])

  const creatorAvatar = useMemo(() => {
    const fromItem = String(items[0]?.authorAvatarUrl ?? '').trim()
    return fromItem || creatorAvatarFromQuery
  }, [items, creatorAvatarFromQuery])

  const cover = useMemo(() => {
    if (creatorAvatar) return creatorAvatar
    if (items[0]?.thumbnailUrl?.trim()) return items[0].thumbnailUrl.trim()
    const st = String(sourceVideo?.thumbnailUrl ?? '').trim()
    if (st) return st
    return DEFAULT_COVER
  }, [items, creatorAvatar, sourceVideo])

  const title = localizeAudioTitle(
    items[0]?.audioTitle || audioTitleFromQuery,
    t,
    {
      name: items[0]?.authorDisplayName || creatorFromQuery || 'Vibely',
      key: 'upload.photo.originalSound',
    },
  )
  const creator =
    items[0]?.authorDisplayName ||
    creatorFromQuery ||
    t('studio.inspiration.creatorFallback')
  const creatorUsername = String(items[0]?.authorUsername ?? '')
    .trim()
    .replace(/^@/, '')
  const creatorUsernameResolved =
    creatorUsername || creatorUsernameFromQuery
  const creatorProfileHref = creatorUsernameResolved
    ? `/@${encodeURIComponent(creatorUsernameResolved)}`
    : ''
  const heroVideo = useMemo(() => {
    const fromItem = String(items[0]?.videoUrl ?? '').trim()
    if (fromItem) return fromItem
    return String(sourceVideo?.videoUrl ?? '').trim()
  }, [items, sourceVideo])

  /** API có thể trả 0 bài; video gốc từ query vẫn hiển thị — cộng vào số đếm nếu chưa có trong danh sách. */
  const displayedVideoCount = useMemo(() => {
    const ids = new Set(items.map((v) => String(v.publicId)))
    let n = items.length
    const sourcePublicId = normalizeVideoPublicId(sourceVideo?.publicId)
    if (
      sourcePublicId &&
      String(sourceVideo.videoUrl ?? '').trim() !== '' &&
      !ids.has(sourcePublicId)
    ) {
      n += 1
    }
    return n
  }, [items, sourceVideo])

  const soundPageHref = useMemo(() => {
    const q = searchParams.toString()
    return q ? `/sound?${q}` : null
  }, [searchParams])

  const soundOwnerVibelyId = useMemo(() => {
    const r = String(creatorUsernameResolved ?? '')
      .trim()
      .replace(/^@/, '')
    if (r) return r
    const i = String(items[0]?.authorUsername ?? '')
      .trim()
      .replace(/^@/, '')
    if (i) return i
    return String(creatorUsernameFromQuery ?? '')
      .trim()
      .replace(/^@/, '')
  }, [creatorUsernameResolved, items, creatorUsernameFromQuery])

  const soundGridVideoIds = useMemo(() => {
    const ids = items.map((v) => v?.publicId).filter(Boolean)
    if (ids.length > 0) return ids
    const sourceId = sourceVideo?.publicId
    return sourceId && String(sourceVideo?.videoUrl ?? '').trim() ? [sourceId] : []
  }, [items, sourceVideo?.publicId, sourceVideo?.videoUrl])

  useEffect(() => {
    setSoundGridPlayingId((prev) => {
      if (prev != null && soundGridVideoIds.includes(prev)) {
        return prev
      }
      return null
    })
  }, [soundGridVideoIds])

  const focusSoundGridVideo = React.useCallback((publicId) => {
    if (publicId == null) return
    setSoundGridPlayingId(publicId)
  }, [])

  const shareVideo = useMemo(() => {
    if (sourceVideo && isVideoPublicId(sourceVideo.publicId)) return sourceVideo
    const first = items.find((v) => isVideoPublicId(v?.publicId))
    return first ?? null
  }, [sourceVideo, items])

  const reportVideoPublicId = useMemo(() => {
    if (shareVideo?.publicId) return normalizeVideoPublicId(shareVideo.publicId)
    return normalizeVideoPublicId(sourceVideoId)
  }, [shareVideo, sourceVideoId])

  const openSoundShare = () => {
    if (!isVideoPublicId(shareVideo?.publicId)) return
    setSoundMoreOpen(false)
    setShareModalOpen(true)
  }

  const openSoundReportMenu = () => {
    setSoundMoreOpen((open) => !open)
  }

  const openSoundReport = () => {
    setSoundMoreOpen(false)
    if (redirectGuestToLogin(navigate, token)) return
    if (!reportVideoPublicId) return
    setReportModalOpen(true)
  }

  const PLAY_RING_R = 28
  const playRingLen = 2 * Math.PI * PLAY_RING_R
  const playRingOffset = playRingLen * (1 - soundProgress)

  return (
    <section className="vibely-sound-page flex h-dvh max-h-dvh min-h-0 flex-col bg-black text-zinc-100 lg:flex-row">
      <div className="hidden shrink-0 lg:block">
        <Sidebar
          menuItems={menuItems}
          activeMenu=""
          onSelectMenu={handleSelectMenu}
          token={token}
          user={user}
          onLogout={token ? logout : undefined}
        />
      </div>

      <div className="scrollbar-none min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-y-contain">
      <audio
        ref={soundAudioRef}
        src={audioUrl || undefined}
        preload="metadata"
        className="hidden"
      />
      <div className="vibely-sound-hero relative overflow-hidden border-b border-zinc-800/90">
        {heroVideo ? (
          <video
            src={heroVideo}
            poster={cover}
            muted
            autoPlay
            loop
            playsInline
            className="vibely-sound-hero-media pointer-events-none absolute inset-0 h-full w-full object-cover opacity-30 blur-xl"
          />
        ) : (
          <img
            src={cover}
            alt=""
            className="vibely-sound-hero-media pointer-events-none absolute inset-0 h-full w-full object-cover opacity-30 blur-xl"
          />
        )}
        <div className="vibely-sound-hero-scrim absolute inset-0 bg-linear-to-b from-black/70 via-black/75 to-black" />
        <div className="relative mx-auto w-full max-w-[1200px] px-4 py-5 lg:px-6">
          <header className="mt-2 flex flex-wrap items-start gap-4">
            <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-lg ring-1 ring-zinc-700">
              <img
                src={cover}
                alt=""
                className="h-full w-full object-cover"
                referrerPolicy="no-referrer"
                onError={(e) => {
                  e.currentTarget.src = DEFAULT_COVER
                }}
              />
              <button
                type="button"
                disabled={!audioUrl}
                aria-label={soundPlaying ? 'Tạm dừng âm thanh' : 'Phát âm thanh'}
                className="vibely-sound-play-btn absolute inset-0 flex items-center justify-center bg-black/35 transition hover:bg-black/45 disabled:cursor-not-allowed disabled:opacity-40"
                onClick={() => {
                  const el = soundAudioRef.current
                  if (!el || !audioUrl) return
                  if (soundPlaying) {
                    el.pause()
                  } else {
                    void el.play().catch(() => {})
                  }
                }}
              >
                {soundPlaying ? (
                  <svg
                    className="vibely-sound-play-ring pointer-events-none absolute h-[3.35rem] w-[3.35rem]"
                    viewBox="0 0 64 64"
                    aria-hidden
                  >
                    <circle
                      cx="32"
                      cy="32"
                      r={PLAY_RING_R}
                      fill="none"
                      stroke="currentColor"
                      strokeOpacity="0.35"
                      strokeWidth="2.75"
                    />
                    <circle
                      cx="32"
                      cy="32"
                      r={PLAY_RING_R}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.75"
                      strokeLinecap="round"
                      strokeDasharray={playRingLen}
                      strokeDashoffset={playRingOffset}
                      transform="rotate(-90 32 32)"
                      className="transition-[stroke-dashoffset] duration-150 ease-linear"
                    />
                  </svg>
                ) : null}
                {soundPlaying ? (
                  <IoPause
                    aria-hidden
                    className="vibely-sound-play-icon relative z-[1] h-8 w-8 shrink-0 text-white drop-shadow-md"
                  />
                ) : (
                  <IoPlay
                    aria-hidden
                    className="vibely-sound-play-icon relative z-[1] h-10 w-10 shrink-0 translate-x-0.5 text-white drop-shadow-md"
                  />
                )}
              </button>
            </div>
            <div className="flex min-w-0 flex-1 items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h1 className="line-clamp-2 text-[clamp(22px,3.2vw,42px)] font-extrabold leading-[1.08] tracking-tight text-zinc-100">
                  {title}
                </h1>
                {creatorProfileHref ? (
                  <Link
                    to={creatorProfileHref}
                    className="mt-1 inline-block text-lg italic text-zinc-200 transition hover:text-white hover:underline"
                  >
                    {creator}
                  </Link>
                ) : (
                  <p className="mt-1 text-lg italic text-zinc-200">{creator}</p>
                )}
                <p className="mt-1 text-xs text-zinc-400">
                  {displayedVideoCount}{' '}
                  {displayedVideoCount === 1 ? 'video' : 'videos'}
                </p>
              </div>
              <div className="relative flex shrink-0 items-center gap-0.5 pt-1">
                <button
                  type="button"
                  aria-label="Chia sẻ"
                  disabled={!isVideoPublicId(shareVideo?.publicId)}
                  className="vibely-sound-action-btn flex h-10 w-10 cursor-pointer items-center justify-center rounded-full text-zinc-100 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
                  onClick={openSoundShare}
                >
                  <IoArrowRedo className="text-2xl" aria-hidden />
                </button>
                <div className="relative" ref={soundMoreRef}>
                  <button
                    type="button"
                    aria-label="Thêm"
                    aria-expanded={soundMoreOpen}
                    className="vibely-sound-action-btn flex h-10 w-10 cursor-pointer items-center justify-center rounded-full text-zinc-100 transition hover:bg-white/10"
                    onClick={openSoundReportMenu}
                  >
                    <IoEllipsisHorizontal className="text-2xl" aria-hidden />
                  </button>
                  {soundMoreOpen ? (
                    <div
                      role="menu"
                      className="vibely-sound-more-menu absolute right-0 top-[calc(100%+6px)] z-40 min-w-[168px] overflow-hidden rounded-xl border border-white/10 bg-[#2f2f2f] py-1 shadow-[0_12px_40px_rgba(0,0,0,0.45)]"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        className="flex w-full cursor-pointer items-center gap-3 px-3.5 py-3 text-left text-[14px] font-medium text-zinc-100 transition hover:bg-white/[0.06]"
                        onClick={openSoundReport}
                        disabled={!reportVideoPublicId}
                      >
                        <LuFlag className="h-[18px] w-[18px] shrink-0" aria-hidden />
                        <span>Báo cáo</span>
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          </header>
        </div>
      </div>

      <div className="mx-auto w-full max-w-[1200px] px-4 py-6 lg:px-6">
        <section>
          {loading ? <p className="text-zinc-400">Đang tải video…</p> : null}
          {error ? <p className="text-red-400">{error}</p> : null}
          {!loading && !error && items.length === 0 ? (
            <div className="space-y-5">
              {sourceVideoId != null && sourceLoading ? (
                <p className="text-zinc-400">Đang tải video gốc…</p>
              ) : null}
              {sourceVideoId != null && sourceError && !sourceVideo ? (
                <p className="text-sm text-red-400/90">{sourceError}</p>
              ) : null}
              {sourceVideo?.videoUrl?.trim() ? (
                <SoundGridVideoCard
                  video={sourceVideo}
                  coverFallback={cover}
                  wideSource
                  soundPageHref={soundPageHref}
                  soundOwnerVibelyId={soundOwnerVibelyId}
                  playing={sourceVideo?.publicId === soundGridPlayingId}
                  onHoverPreview={focusSoundGridVideo}
                  openState={{ viewTrafficSource: 'other' }}
                />
              ) : null}
              {!sourceLoading &&
              !sourceVideo?.videoUrl?.trim() &&
              !(sourceVideoId != null && sourceError) ? (
                <p className="text-zinc-500">
                  Chưa có video nào dùng âm thanh này.
                </p>
              ) : null}
            </div>
          ) : null}
          {items.length > 0 ? (
            <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
              {items.map((v) => (
                <SoundGridVideoCard
                  key={String(v.publicId)}
                  video={v}
                  coverFallback={cover}
                  wideSource={false}
                  soundPageHref={soundPageHref}
                  soundOwnerVibelyId={soundOwnerVibelyId}
                  playing={v.publicId === soundGridPlayingId}
                  onHoverPreview={focusSoundGridVideo}
                  openState={{ viewTrafficSource: 'other' }}
                />
              ))}
            </div>
          ) : null}
        </section>
      </div>
      </div>

      {mobileLayout ? (
        <MobileFeedBottomNav
          token={token}
          user={user}
          activeId=""
          onSelectMenu={handleSelectMenu}
        />
      ) : null}

      <VideoShareModal
        open={shareModalOpen}
        onClose={() => setShareModalOpen(false)}
        videoId={shareVideo?.publicId}
        authorUsername={shareVideo?.authorUsername}
        videoTitle={shareVideo?.title ?? title}
        token={token}
      />
      <FeedReportModal
        open={reportModalOpen}
        onClose={() => setReportModalOpen(false)}
        videoPublicId={reportVideoPublicId}
        token={token}
      />
    </section>
  )
}

