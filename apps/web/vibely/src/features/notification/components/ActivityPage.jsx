import React from 'react'
import { CreatorGridShell } from '@/features/feed/components/CreatorGridShell.jsx'
import { ActivityPanel } from '@/features/notification/components/ActivityPanel.jsx'
import { useAuth } from '@/features/auth/hooks/useAuth.js'

export function ActivityPage() {
  const { token, user, logout } = useAuth()
  return (
    <CreatorGridShell activeMenu="activity" token={token} user={user} onLogout={logout}>
      <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-col px-4 py-5">
        <ActivityPanel fullPage />
      </div>
    </CreatorGridShell>
  )
}
