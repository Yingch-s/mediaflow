import { useEffect, useRef } from 'react'

export function useVisiblePoll(enabled, interval, task, { immediate = true } = {}) {
  const callback = useRef(task)
  useEffect(() => { callback.current = task }, [task])
  useEffect(() => {
    if (!enabled) return undefined
    let stopped = false
    let timer
    let active
    async function poll() {
      window.clearTimeout(timer)
      if (stopped || document.hidden || active) return
      const attempt = new AbortController()
      active = attempt
      try { await callback.current(attempt.signal) } catch { /* a later poll retries */ }
      if (active !== attempt) return
      active = undefined
      if (!stopped && !document.hidden) timer = window.setTimeout(poll, interval)
    }
    function onVisibility() {
      if (!document.hidden) { void poll(); return }
      window.clearTimeout(timer)
      active?.abort()
      active = undefined
    }
    document.addEventListener('visibilitychange', onVisibility)
    if (immediate) void poll()
    else timer = window.setTimeout(poll, interval)
    return () => {
      stopped = true
      active?.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled, interval, immediate])
}
