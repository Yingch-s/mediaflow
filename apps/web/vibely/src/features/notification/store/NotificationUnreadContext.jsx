import React, { createContext, useCallback, useContext, useState } from 'react'
import { apiClient } from '@/shared/api/client.js'
import { useAuth } from '@/features/auth/hooks/useAuth.js'
import { useVisiblePoll } from '@/mediaflow/useVisiblePoll.js'

const NotificationUnreadContext = createContext(null)

export function NotificationUnreadProvider({ children }) {
  const { token, user } = useAuth()
  const [state, setState] = useState(null)
  const refreshUnreadCount = useCallback(async (signal) => {
    if (!token || user?.role === 'ADMIN') return
    try {
      const data = await apiClient.getNotificationUnreadCount(token, signal)
      if (!signal?.aborted) setState({ token, count: Number(data.count) || 0 })
    } catch { /* keep the last known count */ }
  }, [token, user?.role])
  useVisiblePoll(token && user?.role !== 'ADMIN' ? token : null, 4000, refreshUnreadCount)
  const decrementUnreadCount = useCallback((by = 1) => {
    setState(previous => previous?.token === token ? { token, count: Math.max(0, previous.count - by) } : previous)
  }, [token])
  return <NotificationUnreadContext.Provider value={{
    unreadCount: state?.token === token ? state?.count ?? 0 : 0, refreshUnreadCount, decrementUnreadCount,
  }}>{children}</NotificationUnreadContext.Provider>
}

const fallback = { unreadCount: 0, refreshUnreadCount: async () => {}, decrementUnreadCount: () => {} }

export function useNotificationUnread() {
  return useContext(NotificationUnreadContext) ?? fallback
}
