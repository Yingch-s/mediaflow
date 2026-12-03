import { request } from '@mediaflow/api'
import { toQuery } from '@/shared/api/http.js'
import { DEFAULT_AVATAR_URL } from '@/features/profile/utils/avatarUrl.js'

export function mediaFlowVideo(video) {
  return {
    ...video,
    publicId: video.videoId,
    description: video.description || video.title,
    authorDisplayName: video.authorDisplayName || video.authorUsername,
    authorAvatarUrl: video.authorAvatarUrl || DEFAULT_AVATAR_URL,
    thumbnailUrl: video.coverUrl ?? '',
    createdAt: video.publishedAt,
    privacy: 'PUBLIC',
    mediaflowPlayback: true,
  }
}

export const mediaFlowAuthor = (author) => ({
  ...author,
  displayName: author.displayName || author.username,
  avatarUrl: author.avatarUrl || DEFAULT_AVATAR_URL,
  mediaFlowAuthor: true,
})

export async function discoveryPage(path, { size = 24, cursor, token, startAt, signal } = {}) {
  const result = await request(path + toQuery({ limit: size, cursor, startAt }), { signal }, token)
  return {
    ...result,
    items: result.items.map(mediaFlowVideo),
    hasNext: Boolean(result.nextCursor),
  }
}

export async function discoverySearch(q, { limit = 20, cursor, token, signal } = {}) {
  const result = await request('/discovery/search' + toQuery({ q, limit, cursor }), { signal }, token)
  return {
    ...result,
    authors: result.authors.map(mediaFlowAuthor),
    videos: result.videos.map(mediaFlowVideo),
  }
}
