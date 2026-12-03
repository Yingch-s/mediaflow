import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { ApiError, request, type AccountProfile, type Api, type Login, type ProfileDraft } from './api'

interface Session extends Login {
  username: string
  profile?: AccountProfile
}

type Registration = { username: string; password: string; displayName: string }

interface Auth {
  session: Session | null
  ready: boolean
  signIn: (username: string, password: string) => Promise<AccountProfile>
  reactivate: (username: string, password: string) => Promise<AccountProfile>
  signOut: () => Promise<void>
  register: (draft: Registration) => Promise<AccountProfile>
  refreshProfile: () => Promise<AccountProfile | null>
  updateProfile: (draft: ProfileDraft) => Promise<AccountProfile>
  api: Api
}

const sessionKey = 'mediaflow.web.session'
const AuthContext = createContext<Auth | null>(null)

function readSession(): Session | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null') as Session | null
    if (value?.accessToken && value.username && Date.parse(value.expiresAt) > Date.now()) {
      return { username: value.username, accessToken: value.accessToken, tokenType: 'Bearer', expiresAt: value.expiresAt }
    }
  } catch {
    // A malformed saved session is treated as signed out.
  }
  sessionStorage.removeItem(sessionKey)
  return null
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [saved] = useState(readSession)
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(saved === null)
  const active = useRef<Session | null>(saved)

  const store = useCallback((value: Session | null) => {
    active.current = value
    setSession(value)
    if (value) {
      const { username, accessToken, tokenType, expiresAt } = value
      sessionStorage.setItem(sessionKey, JSON.stringify({ username, accessToken, tokenType, expiresAt }))
    } else {
      sessionStorage.removeItem(sessionKey)
    }
  }, [])

  useEffect(() => {
    if (!saved) return
    const controller = new AbortController()
    request<AccountProfile>('/me/profile', { signal: controller.signal }, saved.accessToken).then(profile => {
      if (!controller.signal.aborted && active.current === saved) store({ ...saved, username: profile.username, profile })
    }).catch(failure => {
      if (!controller.signal.aborted && failure instanceof ApiError && failure.status === 401 && active.current === saved) store(null)
    }).finally(() => { if (!controller.signal.aborted) setReady(true) })
    return () => controller.abort()
  }, [saved, store])

  const establish = useCallback(async (login: Login) => {
    const profile = await request<AccountProfile>('/me/profile', {}, login.accessToken)
    store({ ...login, username: profile.username, profile })
    return profile
  }, [store])

  const signIn = useCallback(async (username: string, password: string) =>
    establish(await request<Login>('/auth/login', { method: 'POST', body: { username, password } })), [establish])

  const reactivate = useCallback(async (username: string, password: string) =>
    establish(await request<Login>('/auth/reactivate-account', { method: 'POST', body: { username, password } })), [establish])

  const register = useCallback(async (draft: Registration) =>
    establish(await request<Login>('/auth/register', { method: 'POST', body: draft })), [establish])

  const signOut = useCallback(async () => {
    const token = active.current?.accessToken
    store(null)
    if (token) await request('/auth/session', { method: 'DELETE' }, token).catch(() => undefined)
  }, [store])

  const api: Api = useCallback(async <T,>(path: string, options?: Parameters<Api>[1]) => {
    const token = active.current?.accessToken
    try {
      return await request<T>(path, options, token)
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401 && active.current?.accessToken === token) store(null)
      throw failure
    }
  }, [store])

  const saveProfile = useCallback(async (options?: Parameters<Api>[1]) => {
    const current = active.current
    const profile = await api<AccountProfile>('/me/profile', options)
    if (current && active.current?.accessToken === current.accessToken) store({ ...current, username: profile.username, profile })
    return profile
  }, [api, store])

  const refreshProfile = useCallback(() => active.current ? saveProfile() : Promise.resolve(null), [saveProfile])
  const updateProfile = useCallback((body: ProfileDraft) => saveProfile({ method: 'PUT', body }), [saveProfile])

  return <AuthContext.Provider value={{ session, ready, signIn, reactivate, signOut, register, refreshProfile, updateProfile, api }}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const auth = useContext(AuthContext)
  if (!auth) throw new Error('AuthProvider is required.')
  return auth
}
