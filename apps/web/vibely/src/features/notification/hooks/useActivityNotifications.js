import { useCallback, useEffect, useRef, useState } from 'react'
import { apiClient } from '@/shared/api/client.js'
import { mapNotificationItem, mapSystemNotificationItem } from '@/features/notification/utils/activityApiMappers.js'
import { useVisiblePoll } from '@/mediaflow/useVisiblePoll.js'

export function useActivityNotifications({ token, enabled, filter = 'all' }) {
  const [items, setItems] = useState([])
  const [systemInboxPreview, setSystemInboxPreview] = useState('')
  const [cursor, setCursor] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const request = useRef(null)

  const refresh = useCallback(async ({ signal, older = null, quiet = false } = {}) => {
    if (!token || (quiet && request.current)) return
    request.current?.abort()
    const active = new AbortController()
    request.current = active
    const abort = () => active.abort()
    signal?.addEventListener('abort', abort, { once: true })
    if (!quiet) {
      setLoading(true)
      setError(null)
    }
    try {
      const data = await apiClient.getNotifications(token, { filter, cursor: older, signal: active.signal })
      if (active.signal.aborted) return
      const rows = data.items.map(mapNotificationItem)
      setItems(previous => {
        if (older === null) return rows
        const ids = new Set(previous.map(item => item.id))
        return [...previous, ...rows.filter(item => !ids.has(item.id))]
      })
      setCursor(data.nextCursor)
      if (older === null) setSystemInboxPreview(data.systemInboxPreview ?? '')
      setError(null)
    } catch (failure) {
      if (!active.signal.aborted && !quiet) setError(failure)
    } finally {
      signal?.removeEventListener('abort', abort)
      if (request.current === active) {
        request.current = null
        setLoading(false)
      }
    }
  }, [filter, token])

  useEffect(() => {
    setItems([])
    setCursor(null)
    if (!enabled || !token) return undefined
    void refresh()
    return () => { request.current?.abort(); request.current = null }
  }, [enabled, refresh, token])
  const [expanded, setExpanded] = useState(false)
  useEffect(() => { setExpanded(false) }, [filter, token])
  useVisiblePoll(enabled && token && !expanded ? token + filter : null, 4000,
    signal => refresh({ signal, quiet: true }), { immediate: false })

  const markItemRead = useCallback((notificationId) => {
    setItems(previous => previous.map(item => item.id === String(notificationId) ? { ...item, read: true } : item))
  }, [])

  return { items, systemInboxPreview, loading, error, refresh, markItemRead,
    hasMore: cursor !== null, loadMore: () => { setExpanded(true); return refresh({ older: cursor }) } }
}

export function useSystemNotifications({ token, enabled, filter = 'all' }) {
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const refresh = useCallback(async () => {
    if (!token) return
    setLoading(true)
    setError(null)
    try {
      const data = await apiClient.getSystemNotifications(token, { filter })
      setItems(data.items.map(mapSystemNotificationItem))
    } catch (failure) {
      setError(failure)
      setItems([])
    } finally { setLoading(false) }
  }, [filter, token])
  useEffect(() => { if (enabled && token) void refresh() }, [enabled, refresh, token])
  return { items, loading, error, refresh }
}
