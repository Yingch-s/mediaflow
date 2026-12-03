import React, { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { IoArrowBack, IoClose, IoVolumeHighOutline, IoVolumeMuteOutline } from 'react-icons/io5'
import { useParams } from 'react-router-dom'
import { useAuth } from '@/features/auth/hooks/useAuth'
import { LiveBadge } from '@/features/live/components/LiveBadge.jsx'
import { LiveSidebar } from '@/features/live/components/LiveSidebar.jsx'
import { LiveStateView } from '@/features/live/components/LiveStateView.jsx'
import { LivePlayer } from '@/features/live/components/player/LivePlayer.jsx'
import { LiveActionBar } from '@/features/live/components/room/LiveActionBar.jsx'
import { LiveChat } from '@/features/live/components/room/LiveChat.jsx'
import { LiveGiftPanel } from '@/features/live/components/room/LiveGiftPanel.jsx'
import { LiveHostInfo } from '@/features/live/components/room/LiveHostInfo.jsx'
import { LiveViewerCount } from '@/features/live/components/room/LiveViewerCount.jsx'
import {
  getLiveCategoryLabelKey,
  LIVE_FEED_FILTER,
  LIVE_PATHS,
  LIVE_ROOM_EVENT,
  LIVE_STATUS,
} from '@/features/live/constants/liveConstants.js'
import { useLiveChat } from '@/features/live/hooks/useLiveChat.js'
import { useLiveDetail, useLiveDiscovery, useLiveReplay } from '@/features/live/hooks/useLiveData.js'
import {
  useLiveAuthGate,
  useLiveFollow,
  useLiveGifts,
  useLiveLikes,
  useLiveShare,
  useLiveViewerCount,
} from '@/features/live/hooks/useLiveInteractions.js'
import { useLiveMobileLayout } from '@/features/live/hooks/useLiveMobileLayout.js'
import { useLiveNavigation } from '@/features/live/hooks/useLiveNavigation.js'
import { formatLiveViewerCount } from '@/features/live/utils/formatLiveCount.js'
import { RESOURCE_STATUS } from '@/features/live/hooks/useLiveResource.js'
import { useLiveRoom } from '@/features/live/hooks/useLiveRoom.js'

function RoomIconButton({ label, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-black/35 text-white backdrop-blur-sm transition hover:bg-black/55"
    >
      {children}
    </button>
  )
}

/** Offered on an ended LIVE when a replay exists for this viewer (the host also sees pending ones). */
function ReplayButton({ live, token, onOpen }) {
  const { t } = useTranslation()
  const replay = useLiveReplay({ liveId: live.id, token, enabled: Boolean(live.recordingEnabled) })
  if (!replay.data) return null
  return (
    <div className="pointer-events-none absolute inset-x-0 top-1/2 z-10 flex translate-y-14 justify-center">
      <button
        type="button"
        onClick={onOpen}
        className="pointer-events-auto cursor-pointer rounded-full bg-[#fe2c55] px-5 py-2 text-[13px] font-semibold text-white hover:bg-[#e6284c]"
      >
        {t('livePage.replay.watchReplay')}
      </button>
    </div>
  )
}

/** All interactive room state; rendered only once metadata is loaded. */
function LiveRoom({ live, token, user, isMobile, onBack, onOpenReplay, onStatusChange }) {
  const { t } = useTranslation()
  const { logout } = useAuth()
  const { openLive, goLive } = useLiveNavigation()
  const discovery = useLiveDiscovery({ category: LIVE_FEED_FILTER.RECOMMENDED, token })
  const requireAuth = useLiveAuthGate()
  const isEnded = live.status === LIVE_STATUS.ENDED

  const room = useLiveRoom({ liveId: live.id, token, enabled: !isEnded, initialViewerCount: live.viewerCount })
  const viewerCount = useLiveViewerCount({ room, initialCount: live.viewerCount })
  const chat = useLiveChat({ room, user })
  const likes = useLiveLikes({ liveId: live.id, token, room, initialCount: live.likeCount })
  const follow = useLiveFollow({ hostId: live.host?.id, token, initialFollowing: live.host?.followedByViewer })
  const gifts = useLiveGifts({ liveId: live.id, token })
  const { share, copied } = useLiveShare({ liveId: live.id, title: live.title })
  const [giftOpen, setGiftOpen] = useState(false)
  const [muted, setMuted] = useState(true)
  const [streamSignal, setStreamSignal] = useState(null)

  useEffect(
    () =>
      room.subscribe(LIVE_ROOM_EVENT.STATUS, (payload) => {
        if (payload?.status) onStatusChange(payload.status, payload.reason)
      }),
    [room.subscribe, onStatusChange],
  )

  useEffect(
    () =>
      room.subscribe(LIVE_ROOM_EVENT.STREAM, (payload) => {
        if (typeof payload?.publishing === 'boolean') {
          setStreamSignal({ publishing: payload.publishing, reconnectDeadline: payload.reconnectDeadline ?? null,
            allowComments: payload.allowComments })
        }
      }),
    [room.subscribe],
  )

  const commentsEnabled = Boolean(streamSignal?.allowComments ?? live.settings?.allowComments) && !isEnded
  const giftsEnabled = Boolean(live.settings?.allowGifts) && !isEnded
  const categoryLabel = t(getLiveCategoryLabelKey(live.categoryId))

  const handleLike = () => {
    if (!isEnded && requireAuth()) likes.like()
  }
  const handleFollow = () => {
    if (requireAuth()) void follow.toggle()
  }
  const handleGift = () => {
    if (giftsEnabled && requireAuth()) setGiftOpen(true)
  }
  const closeGifts = useCallback(() => setGiftOpen(false), [])

  const hostInfo = (overlay) => (
    <LiveHostInfo
      host={live.host}
      subtitle={overlay ? undefined : categoryLabel}
      following={follow.following}
      followBusy={follow.busy}
      onToggleFollow={handleFollow}
      showFollow={!live.isOwner}
      overlay={overlay}
    />
  )

  const actionBar = (vertical) => (
    <LiveActionBar
      likeCount={likes.likeCount}
      bursts={likes.bursts}
      onLike={handleLike}
      onBurstDone={likes.removeBurst}
      onShare={share}
      shareCopied={copied}
      onGift={handleGift}
      giftsEnabled={giftsEnabled}
      vertical={vertical}
    />
  )

  const chatView = (overlay, className) => (
    <LiveChat
      messages={chat.messages}
      status={chat.status}
      onSend={chat.sendComment}
      onRetry={chat.retryComment}
      onRequireAuth={requireAuth}
      commentsEnabled={commentsEnabled}
      overlay={overlay}
      className={className}
    />
  )

  const giftPanel = (
    <LiveGiftPanel
      open={giftOpen}
      onClose={closeGifts}
      catalog={gifts.catalog}
      onLoad={gifts.loadCatalog}
      onSend={gifts.sendGift}
      sendingId={gifts.sendingId}
      lastSent={gifts.lastSent}
    />
  )

  const replayButton = isEnded ? <ReplayButton live={live} token={token} onOpen={onOpenReplay} /> : null

  const muteButton = (
    <RoomIconButton label={muted ? t('livePage.unmute') : t('livePage.mute')} onClick={() => setMuted((value) => !value)}>
      {muted ? <IoVolumeMuteOutline className="text-lg" aria-hidden /> : <IoVolumeHighOutline className="text-lg" aria-hidden />}
    </RoomIconButton>
  )

  if (isMobile) {
    return (
      <section className="vibely-keep-dark live-room-mobile relative h-dvh max-h-dvh overflow-hidden bg-black text-white">
        <LivePlayer live={live} muted={muted} streamSignal={streamSignal} showQuality className="absolute inset-0" />
        {replayButton}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-linear-to-b from-black/70 to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[55%] bg-linear-to-t from-black/85 via-black/40 to-transparent" />

        <header className="absolute inset-x-0 top-0 z-10 flex items-center gap-2 px-3 pt-[max(12px,env(safe-area-inset-top))]">
          <div className="min-w-0 max-w-[60%]">{hostInfo(true)}</div>
          <div className="ml-auto flex items-center gap-2">
            <LiveViewerCount count={viewerCount} compact />
            {muteButton}
            <RoomIconButton label={t('common.close')} onClick={onBack}>
              <IoClose className="text-xl" aria-hidden />
            </RoomIconButton>
          </div>
        </header>

        <div className="absolute left-3 right-3 top-[calc(max(12px,env(safe-area-inset-top))+56px)] z-10 flex items-center gap-2">
          <LiveBadge />
          <span className="rounded-full bg-black/35 px-2 py-0.5 text-[11px] font-semibold backdrop-blur-sm">{categoryLabel}</span>
        </div>

        <div className="absolute bottom-[calc(max(12px,env(safe-area-inset-bottom))+64px)] right-3 z-10">
          {actionBar(true)}
        </div>

        <div className="absolute inset-x-0 bottom-0 z-10 px-3 pb-[max(12px,env(safe-area-inset-bottom))] pr-[72px]">
          <p className="mb-1 line-clamp-2 text-[14px] font-semibold drop-shadow">{live.title}</p>
          {chatView(true, 'h-[34dvh]')}
        </div>

        {giftPanel}
      </section>
    )
  }

  return (
    <section className="vibely-live-page live-watch flex h-dvh max-h-dvh min-h-0 bg-black text-zinc-100 lg:flex-row">
      <div className="hidden shrink-0 lg:flex">
        <LiveSidebar
          activeNav="explore"
          recommendedLives={(discovery.data?.recommendedHosts ?? []).map((item) =>
            item.id === live.id ? { ...item, viewerCount } : item,
          )}
          onSelectLive={openLive}
          onGoLive={goLive}
          token={token}
          onLogout={token ? logout : undefined}
        />
      </div>

      <div className="flex min-h-0 min-w-0 flex-1">
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 items-center justify-center px-3 pt-3 lg:px-5 lg:pt-4">
            <div className="vibely-keep-dark relative aspect-video h-full max-h-full w-full max-w-full overflow-hidden rounded-xl bg-black ring-1 ring-white/10">
              <LivePlayer live={live} muted={muted} streamSignal={streamSignal} showQuality className="absolute inset-0" />
              {replayButton}
              <div className="absolute left-3 top-3 z-10 max-w-[calc(100%-1.5rem)]">
                {hostInfo(true)}
              </div>
              <div className="absolute bottom-3 left-3 z-10">
                <LiveBadge />
              </div>
              <div className="absolute bottom-3 right-3 z-10">{muteButton}</div>
              {giftPanel}
            </div>
          </div>

          <footer className="live-watch-bar flex shrink-0 items-center gap-4 px-3 py-3 lg:px-5">
            <button
              type="button"
              onClick={onBack}
              aria-label={t('nav.back')}
              className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full transition hover:bg-white/10"
            >
              <IoArrowBack className="text-xl" aria-hidden />
            </button>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-[16px] font-bold">{live.title}</h1>
              <p className="truncate text-[12px] text-zinc-400">{categoryLabel}</p>
            </div>
            {actionBar(false)}
          </footer>
        </main>

        <aside className="live-watch-chat flex w-[min(380px,34vw)] shrink-0 flex-col border-l border-white/10">
          <h2 className="shrink-0 border-b border-white/10 px-4 py-3 text-[15px] font-bold">
            {t('livePage.viewersLabel', { count: formatLiveViewerCount(viewerCount) })}
          </h2>
          {chatView(false, 'min-h-0 flex-1')}
        </aside>
      </div>
    </section>
  )
}

export function LiveDetailPage() {
  const { t } = useTranslation()
  const { liveId } = useParams()
  const { token, user } = useAuth()
  const { navigate, back } = useLiveNavigation()
  const isMobile = useLiveMobileLayout()
  const detail = useLiveDetail({ liveId, token })
  const live = detail.data
  const { setData } = detail
  const handleStatusChange = useCallback(
    (status, reason) =>
      setData((prev) =>
        prev && prev.status !== status ? { ...prev, status, endReason: reason ?? prev.endReason ?? null } : prev,
      ),
    [setData],
  )

  useEffect(() => {
    document.title = live?.title
      ? t('livePage.room.pageTitle', { title: live.title })
      : t('livePage.nav.exploreLive')
  }, [live?.title, t])

  if (detail.status === RESOURCE_STATUS.LOADING && !live) {
    return (
      <div className="vibely-live-page flex h-dvh items-center justify-center bg-black">
        <LiveStateView variant="loading" />
      </div>
    )
  }

  if (detail.status === RESOURCE_STATUS.ERROR || !live) {
    const notFound = detail.error?.status === 404
    return (
      <div className="vibely-live-page flex h-dvh items-center justify-center bg-black text-zinc-100">
        <LiveStateView
          variant="error"
          title={notFound ? t('livePage.states.notFoundTitle') : undefined}
          description={notFound ? t('livePage.states.notFoundDescription') : t('livePage.states.roomError')}
          actionLabel={notFound ? t('livePage.states.backToDiscovery') : undefined}
          onAction={notFound ? () => navigate(LIVE_PATHS.discovery) : detail.reload}
        />
      </div>
    )
  }

  return (
    <LiveRoom
      live={live}
      token={token}
      user={user}
      isMobile={isMobile}
      onBack={back}
      onOpenReplay={() => navigate(LIVE_PATHS.replay(live.id))}
      onStatusChange={handleStatusChange}
    />
  )
}
