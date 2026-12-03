import React from 'react'
import { useAuth } from '@/features/auth/hooks/useAuth'
import { VerticalVideoFeed } from '@/features/feed/components/VerticalVideoFeed.jsx'

export function FollowingPage() {
  const { token, user, logout, authReady } = useAuth()

  return (
    <VerticalVideoFeed
      token={token}
      user={user}
      onLogout={logout}
      authReady={authReady}
      feedMode="following"
      activeMenuId="following"
    />
  )
}

export default FollowingPage
