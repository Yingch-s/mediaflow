import { useEffect, useRef, useState } from 'react'
import { ApiError, request } from '@mediaflow/api'
import { useAuth } from '@/features/auth/hooks/useAuth.js'

export function usePlayback(videoId) {
  const { token } = useAuth()
  const [link, setLink] = useState(null)
  const [error, setError] = useState('')
  const [generation, setGeneration] = useState(0)
  const position = useRef(0)

  useEffect(() => {
    setLink(null)
    setError('')
    if (!videoId) return undefined
    const controller = new AbortController()
    request(`/feed/${encodeURIComponent(videoId)}/playback?format=hls`, { signal: controller.signal }, token)
      .then(result => { if (!controller.signal.aborted) setLink(result) })
      .catch(failure => {
        if (controller.signal.aborted) return
        setError(failure instanceof ApiError && failure.status === 404
          ? '这条视频当前无法观看。' : '暂时无法获取播放地址。')
      })
    return () => controller.abort()
  }, [videoId, generation, token])

  function refresh(currentTime = position.current) {
    position.current = currentTime
    setLink(null)
    setError('')
    setGeneration(value => value + 1)
  }

  function expired(withinMs = 0) {
    return link && Date.parse(link.expiresAt) <= Date.now() + withinMs
  }

  return {
    url: link?.playbackUrl,
    posterUrl: link?.posterUrl,
    error,
    refresh,
    onReady(video) {
      const previous = position.current
      position.current = 0
      if (previous > 0 && previous < video.duration) video.currentTime = previous
    },
    onSeeking(event) {
      if (expired()) refresh(event.currentTarget.currentTime)
    },
    onError(event) {
      const currentTime = event.currentTarget.currentTime
      if (expired(1000)) refresh(currentTime)
      else {
        position.current = currentTime
        setError('视频暂时无法播放。')
      }
    },
    onHlsFatal(video) {
      position.current = video.currentTime
      setError('视频暂时无法播放。')
    },
  }
}

