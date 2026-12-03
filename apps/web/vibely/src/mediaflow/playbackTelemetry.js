import { useCallback, useEffect, useRef } from 'react'
import { request } from '@mediaflow/api'
import { getVideoDurationSeconds } from '@/features/feed/utils/videoDuration.js'

const MAX_MS = 3600000
const pageSources = new Set(['search', 'explore', 'topic', 'share', 'profile'])

export function mediaFlowPlaybackSource(location, mode, videoId) {
  const path = location.pathname
  if (path.startsWith('/watch/')) {
    if (path.slice('/watch/'.length) !== videoId) return 'foryou'
    const inbound = location.state?.mediaFlowSource
    return pageSources.has(inbound) ? inbound : 'direct'
  }
  if (mode === 'friends' || path === '/friends') return 'friends'
  if (mode === 'following' || path === '/following') return 'following'
  if (path.startsWith('/explore')) return 'explore'
  if (path.startsWith('/tag/')) return 'topic'
  if (path.startsWith('/search')) return 'search'
  if (path.startsWith('/@')) return 'profile'
  return path === '/' || path === '/feed' || path === '/foryou' || mode === 'latest' ? 'foryou' : 'other'
}

const videoTelemetryPath = (id) => '/feed/' + encodeURIComponent(id) + '/telemetry'

export function recordMediaFlowShare(videoId, method, token, shareId = crypto.randomUUID()) {
  return request(videoTelemetryPath(videoId) + '/share', { method: 'POST', body: { shareId, method }, keepalive: true }, token)
}

function send(session, force = false) {
  const duration = session.durationMs
  const current = Math.floor(Math.min(session.watchedMs, duration || MAX_MS))
  const minimum = duration && duration <= 2000 ? Math.min(duration, 500) : 2000
  if (current < minimum) return
  const { ended, acknowledged, confirmedEnd } = session
  if (current <= acknowledged && (!ended || confirmedEnd)) return
  if (!force && (session.pending || performance.now() < session.retryAt
      || acknowledged && current - acknowledged < 5000 && (!ended || confirmedEnd))) return
  if (session.pending && current <= session.sent && (!ended || session.sentEnd)) return
  session.sent = current
  session.sentEnd = ended
  session.pending += 1
  request(videoTelemetryPath(session.videoId) + '/playback', {
    method: 'POST', keepalive: true,
    body: { playbackId: session.playbackId, source: session.source, watchedMs: current, durationMs: duration, ended },
  }, session.token).then(() => {
    session.acknowledged = Math.max(session.acknowledged, current)
    session.confirmedEnd ||= ended
  }).catch(() => {
    session.retryAt = performance.now() + 3000
  }).finally(() => {
    session.pending -= 1
  })
}

export function useMediaFlowPlaybackView(videoId, token, source) {
  const active = useRef(null)
  const currentSource = useRef(source)
  currentSource.current = source

  useEffect(() => {
    if (!videoId) return
    const session = {
      videoId, token, source: currentSource.current, playbackId: crypto.randomUUID(),
      watchedMs: 0, durationMs: null, ended: false, anchor: null,
      acknowledged: 0, confirmedEnd: false, sent: 0, sentEnd: false, pending: 0, retryAt: 0,
    }
    active.current = session
    const onVisibility = () => {
      if (document.hidden) send(session, true)
      session.anchor = null
    }
    const onPageHide = () => send(session, true)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onPageHide)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onPageHide)
      send(session, true)
      if (active.current === session) active.current = null
    }
  }, [videoId, token])

  return useCallback((event) => {
    const session = active.current
    const player = event.currentTarget
    if (!session || player?.dataset.feedVideoId !== session.videoId || document.hidden) return
    const position = player.currentTime * 1000
    if (!Number.isFinite(position)) return
    const duration = Math.round(getVideoDurationSeconds(player) * 1000)
    session.durationMs = duration > 0 && duration <= MAX_MS ? duration : null
    const previous = session.anchor
    const now = performance.now()
    session.anchor = { position, now }
    if (!previous || player.seeking || event.type === 'seeked' || event.type === 'loadedmetadata'
        || event.type === 'playing') return
    const elapsed = now - previous.now
    const advanced = position - previous.position
    if (elapsed > 2500 || elapsed < 0 || player.paused && event.type !== 'ended') return
    if (advanced >= 0 && advanced <= elapsed * Math.max(player.playbackRate, 0.25) + 300) {
      session.watchedMs = Math.min(MAX_MS, session.watchedMs + advanced)
    }
    const clip = session.durationMs
    if (clip && session.watchedMs >= clip * 0.9 && (position >= clip * 0.95 || advanced < 0 && previous.position >= clip * 0.95)) {
      session.ended = true
    }
    send(session)
  }, [])
}
