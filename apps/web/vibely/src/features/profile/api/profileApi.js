import { request, toQuery } from "@/shared/api/http.js";
import { request as mediaFlow } from '@mediaflow/api'
import { discoveryPage, mediaFlowAuthor, mediaFlowVideo } from '@/mediaflow/discoveryApi.js'

function normalizeUsername(username) {
  return String(username ?? "")
    .trim()
    .replace(/^@/, "");
}

const authorPath = (username) => `/authors/${encodeURIComponent(normalizeUsername(username))}`
async function connections(username, direction, { size = 20, cursor, token } = {}) {
  const result = await mediaFlow(authorPath(username) + '/' + direction + toQuery({ limit: size, cursor }), {}, token)
  return { ...result, items: result.items.map(mediaFlowAuthor), hasNext: Boolean(result.nextCursor) }
}

export const profileApi = {
  updateMyProfile: (token, payload) =>
    request("/api/users/me", { method: "PUT", token, body: payload }),
  getPublicProfile: (username, token) => mediaFlow(authorPath(username), {}, token).then(mediaFlowAuthor),
  recordProfileView: (username, { token, viewerKey } = {}) =>
    request(`/api/users/${encodeURIComponent(normalizeUsername(username))}/profile-views`, {
      method: "POST",
      token,
      body: viewerKey ? { viewerKey } : {},
    }),
  getVideosByUsername: (username, options) => discoveryPage(authorPath(username) + '/videos', options),
  getProfileFollowing: (username, options) => connections(username, 'following', options),
  getProfileFollowers: (username, options) => connections(username, 'followers', options),
  getSuggestedCreators: async (token, { size = 24 } = {}) => ({
    items: (await mediaFlow('/discovery/creators' + toQuery({ limit: size }), {}, token)).map(mediaFlowAuthor),
  }),
  getMyLikedVideos: (token, { page = 0, size = 24 } = {}) =>
    request(`/api/users/me/liked-videos${toQuery({ page, size })}`, { token }),
  getMyBookmarkedVideos: async (token, { size = 24 } = {}) => {
    const result = await mediaFlow('/me/bookmarks' + toQuery({ limit: size }), {}, token)
    return { items: result.items.map(({ video }) => mediaFlowVideo(video)) }
  },
  getMyRepostedVideos: (token, { page = 0, size = 24 } = {}) =>
    request(`/api/users/me/reposted-videos${toQuery({ page, size })}`, { token }),
  getMyUploadedVideos: (token, { page = 0, size = 24 } = {}) =>
    request(`/api/users/me/videos${toQuery({ page, size })}`, { token }),
};
