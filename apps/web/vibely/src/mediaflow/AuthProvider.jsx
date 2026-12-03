import React, { useMemo } from 'react'
import { AuthProvider, useAuth } from '@mediaflow/auth'
import { AuthContext } from '@/features/auth/store/auth-context.js'
import { DEFAULT_AVATAR_URL } from '@/features/profile/utils/avatarUrl.js'

function SessionBridge({ children }) {
  const { session, ready, signIn, reactivate, signOut, register, refreshProfile, updateProfile } = useAuth()
  const value = useMemo(() => ({
    authReady: ready,
    token: session?.accessToken ?? null,
    user: session?.profile ? {
      ...session.profile,
      avatarUrl: session.profile.avatarUrl ?? DEFAULT_AVATAR_URL,
    } : null,
    login: signIn,
    logout: signOut,
    refreshProfile,
    register,
    updateProfile,
    reactivateAccount: reactivate,
  }), [session, ready, signIn, reactivate, signOut, register, refreshProfile, updateProfile])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function MediaFlowAuthProvider({ children }) {
  return <AuthProvider><SessionBridge>{children}</SessionBridge></AuthProvider>
}
