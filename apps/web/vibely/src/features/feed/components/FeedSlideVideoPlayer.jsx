import React, { forwardRef, useEffect, useRef } from 'react'
import { FeedVideoPlayer } from '@/features/feed/components/FeedVideoPlayer'
import { usePlayback } from '@/mediaflow/usePlayback.js'

function feedCellIsLandscape(video) {
  const w = Number(video?.sourceWidthPx)
  const h = Number(video?.sourceHeightPx)
  return w > 0 && h > 0 && w >= h
}

/** Video sắc nét nằm giữa khung; phần thừa để lộ nền mờ. */
function feedSharpVideoClass(landscape) {
  if (landscape) {
    return 'absolute z-1 top-1/2 left-0 h-auto max-h-full w-full -translate-y-1/2 aspect-video object-contain'
  }
  return 'absolute z-1 top-0 left-1/2 h-full w-auto max-w-full -translate-x-1/2 aspect-[9/16] object-contain'
}

/**
 * Một chỗ mount FeedVideoPlayer cho slide feed — tránh copy 2 khối props gần giống.
 */
export const FeedSlideVideoPlayer = forwardRef(function FeedSlideVideoPlayer(
  {
    video,
    playbackUrl,
    poster,
    isActive = false,
    reportedHidden = false,
    userPaused = false,
    playbackMuted = false,
    loop = false,
    loadMedia = false,
    hasPlayback = false,
    mobileFullBleed = false,
    commentsDockOpen = false,
    visibilityRatio = 0,
    feedVideoQuality,
    effectiveStageWide = false,
    onPlaybackTick,
    onPlaybackEnded,
    onTogglePlayback,
    onIntrinsicLandscape,
    stopPropagationOnClick = false,
  },
  ref,
) {
  const mediaflowId = isActive && !reportedHidden && video?.mediaflowPlayback ? video.publicId : null
  const playback = usePlayback(mediaflowId)
  const selectedAt = useRef(null)
  const frameMeasured = useRef(false)
  useEffect(() => {
    selectedAt.current = mediaflowId ? performance.now() : null
    frameMeasured.current = false
  }, [mediaflowId])

  const className = mobileFullBleed
    ? 'relative z-1 h-full w-full cursor-pointer'
    : `cursor-pointer bg-transparent ${feedSharpVideoClass(
        feedCellIsLandscape(video) || (isActive && effectiveStageWide),
      )}`

  return (
    <>
    <FeedVideoPlayer
      key={String(video?.publicId)}
      ref={ref}
      videoUrl={video?.mediaflowPlayback ? playback.url : playbackUrl}
      ariaLabel={mediaflowId ? `播放 ${video.title}` : undefined}
      onMediaReady={mediaflowId ? (element) => {
        playback.onReady(element)
        const measure = () => {
          if (frameMeasured.current || selectedAt.current == null || !element.isConnected) return
          frameMeasured.current = true
          performance.measure('mediaflow:watch:first-frame', { start: selectedAt.current, detail: mediaflowId })
        }
        if (element.requestVideoFrameCallback) element.requestVideoFrameCallback(measure)
        else element.addEventListener('playing', measure, { once: true })
      } : undefined}
      onMediaSeeking={mediaflowId ? playback.onSeeking : undefined}
      onMediaError={mediaflowId ? playback.onError : undefined}
      onHlsFatal={mediaflowId ? playback.onHlsFatal : undefined}
      poster={playback.posterUrl ?? poster}
      muted={!isActive || playbackMuted}
      loop={loop}
      loadMedia={loadMedia && hasPlayback && !reportedHidden}
      isActive={isActive && !reportedHidden}
      userPaused={isActive && (userPaused || reportedHidden)}
      visibilityRatio={
        (mobileFullBleed || commentsDockOpen) && isActive ? 1 : visibilityRatio
      }
      feedVideoId={video?.publicId}
      streamQuality={feedVideoQuality}
      sourceHeightPx={video?.sourceHeightPx}
      onHlsQualitiesAvailable={undefined}
      onPlaybackTick={isActive ? onPlaybackTick : undefined}
      onPlaybackEnded={isActive ? onPlaybackEnded : undefined}
      className={className}
      fitContain
      onClick={(event) => {
        if (stopPropagationOnClick) event.stopPropagation()
        onTogglePlayback?.(event)
      }}
      onIntrinsicLandscape={
        isActive
          ? (wide) => onIntrinsicLandscape?.(wide, video?.publicId)
          : undefined
      }
    />
    {mediaflowId && playback.error && <div role="alert" className="absolute inset-0 z-20 grid content-center justify-items-center gap-3 bg-zinc-950/90 px-5 text-center text-white">
      <p>{playback.error}</p>
      <button type="button" className="rounded-md bg-rose-600 px-4 py-2" onClick={() => playback.refresh()}>重试播放</button>
    </div>}
    {mediaflowId && !playback.url && !playback.error && <p role="status" className="pointer-events-none absolute inset-0 z-10 grid place-items-center text-sm text-zinc-200">正在加载视频…</p>}
    </>
  )
})
