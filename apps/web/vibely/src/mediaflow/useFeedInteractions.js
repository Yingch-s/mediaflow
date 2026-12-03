import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '@mediaflow/auth'

function pathFor(selection, action) {
  return `/feed/${encodeURIComponent(selection.videoId)}/${action}`
}

function feedback(error) {
  return error.status === 404 ? '作品已撤回或不可用。' : '暂时无法确认互动状态。'
}

export function useFeedInteractions(videoId, token, patchVideo) {
  const { api } = useAuth()
  const selection = useMemo(() => videoId && token ? { videoId, token } : null, [videoId, token])
  const [view, setView] = useState(null)
  const [revision, setRevision] = useState(0)
  const [pending, setPending] = useState(false)
  const write = useRef(null)
  const current = view?.selection === selection ? view : null

  const applyCounts = useCallback((id, { likeCount, bookmarkCount }) => {
    patchVideo(id, { likeCount, bookmarkCount })
  }, [patchVideo])

  useEffect(() => {
    if (!selection) return undefined
    const controller = new AbortController()
    const inFlight = write.current
    async function read() {
      // If the viewer scrolls away and back during a write, read its committed state.
      if (inFlight?.selection.videoId === selection.videoId) await inFlight.result.catch(() => {})
      if (controller.signal.aborted) return
      try {
        const state = await api(pathFor(selection, 'interactions'), { signal: controller.signal })
        if (controller.signal.aborted) return
        applyCounts(selection.videoId, state)
        setView({ selection, state })
      } catch (error) {
        if (!controller.signal.aborted) setView({ selection, error: feedback(error) })
      }
    }
    void read()
    return () => controller.abort()
  }, [api, selection, revision, applyCounts])

  const toggle = useCallback(async action => {
    if (!selection || !current?.state || current.error || write.current) return
    const enabled = action === 'likes' ? current.state.liked : current.state.bookmarked
    const result = api(pathFor(selection, action), { method: enabled ? 'DELETE' : 'PUT' })
    write.current = { selection, result }
    setPending(true)
    try {
      const state = await result
      applyCounts(selection.videoId, state)
      setView(previous => previous?.selection === selection ? { selection, state } : previous)
    } catch (error) {
      setView(previous => previous?.selection === selection ? { ...previous, error: feedback(error) } : previous)
    } finally {
      write.current = null
      setPending(false)
    }
  }, [api, selection, current, applyCounts])

  function retry() {
    setView(null)
    setRevision(value => value + 1)
  }

  return { state: current?.state, error: current?.error, pending, toggle, retry }
}
