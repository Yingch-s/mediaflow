import React, { createContext, useCallback, useContext, useState } from 'react'
import { apiClient } from '@/shared/api/client.js'
import { useAuth } from '@/features/auth/hooks/useAuth.js'
import { useVisiblePoll } from '@/mediaflow/useVisiblePoll.js'

const ChatInboxBadgeContext = createContext(null)

export function ChatInboxBadgeProvider({ children }) {
  const { token, user } = useAuth()
  const [state, setState] = useState(null)
  const refreshChatInboxBadge = useCallback(async (signal) => {
    if (!token || user?.role === 'ADMIN') return
    try {
      const data = await apiClient.getChatUnreadCount(token, signal)
      if (!signal?.aborted) setState({ token, count: Number(data.count) || 0 })
    } catch { /* keep the last known count */ }
  }, [token, user?.role])
  useVisiblePoll(token && user?.role !== 'ADMIN' ? token : null, 4000, refreshChatInboxBadge)
  return <ChatInboxBadgeContext.Provider value={{
    chatInboxBadgeCount: state?.token === token ? state?.count ?? 0 : 0, refreshChatInboxBadge,
  }}>{children}</ChatInboxBadgeContext.Provider>
}

const fallback = { chatInboxBadgeCount: 0, refreshChatInboxBadge: async () => {} }

export function useChatInboxBadge() {
  return useContext(ChatInboxBadgeContext) ?? fallback
}
