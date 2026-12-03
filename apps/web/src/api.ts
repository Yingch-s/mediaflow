export interface Video {
  videoId: string
  title: string
  status: 'PENDING_UPLOAD' | 'UPLOADED'
  tags?: string[]
  mediaKind?: 'VIDEO' | 'PHOTO'
}

export interface VideoListItem extends Video {
  createdAt: string | null
  publishedAt: string | null
  processing?: MediaJobStatus | null
  removedAt?: string | null
}

export interface MediaJobStatus {
  jobId: string
  status: 'QUEUED' | 'PROCESSING' | 'READY' | 'FAILED'
  progress: number
  errorCode: string | null
  queuedAt: string
  startedAt: string | null
  completedAt: string | null
}

export interface VideoPage {
  items: VideoListItem[]
  nextCursor: string | null
}

export interface Login {
  accessToken: string
  tokenType: 'Bearer'
  expiresAt: string
}

export interface AccountProfile {
  id: string
  username: string
  displayName: string
  bio: string
  role: 'USER' | 'ADMIN'
  privateAccount: boolean
  avatarUrl: string | null
}

export interface ProfileDraft {
  username: string
  displayName: string
  bio?: string
  avatarUrl?: string | null
}

export interface UploadLink {
  uploadId: string
  uploadUrl: string
  requiredHeaders: Record<string, string[]>
  expiresAt: string
}

export interface FeedVideo {
  videoId: string
  title: string
  description?: string
  mediaKind?: 'VIDEO' | 'PHOTO'
  publishedAt: string
  likeCount: number
  bookmarkCount: number
  commentCount: number
  authorId?: string
  authorUsername?: string
  authorDisplayName?: string
  authorAvatarUrl?: string | null
  coverUrl?: string | null
  tags?: string[]
}

export interface VideoComment {
  id: string
  parentId: string | null
  content: string | null
  username: string | null
  createdAt: string
  replyCount: number
  deleted: boolean
  canDelete: boolean
  heartedByCreator?: boolean
}

export interface CommentPage {
  items: VideoComment[]
  nextCursor: string | null
  commentCount: number
}

export interface CreatedComment {
  comment: VideoComment
  commentCount: number
}

export interface InteractionState {
  liked: boolean
  bookmarked: boolean
  likeCount: number
  bookmarkCount: number
}

export interface FeedPage {
  items: FeedVideo[]
  nextCursor: string | null
}

export interface BookmarkPage {
  items: { video: FeedVideo; savedAt: string }[]
  nextCursor: string | null
}

export interface PlaybackLink {
  playbackUrl: string
  expiresAt: string
}

interface Options {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  body?: object
  key?: string
  signal?: AbortSignal
  keepalive?: boolean
}

export type Api = <T>(path: string, options?: Options) => Promise<T>

export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string) {
    super(code)
    this.status = status
    this.code = code
  }
}

export async function request<T>(path: string, options: Options = {}, token?: string): Promise<T> {
  const headers = new Headers({ Accept: 'application/json' })
  if (token) headers.set('Authorization', `Bearer ${token}`)
  if (options.key) headers.set('Idempotency-Key', options.key)
  if (options.body) headers.set('Content-Type', 'application/json')
  const response = await fetch(`/api/v1${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
    keepalive: options.keepalive,
    cache: 'no-store',
  })
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(response.status, body?.code ?? 'request_failed')
  return body as T
}
