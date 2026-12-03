import { toQuery } from "@/shared/api/http.js";
import { request as mediaFlow } from '@mediaflow/api'

export const followApi = {
  follow: (userId, token) =>
    mediaFlow(`/me/following/${encodeURIComponent(userId)}`, { method: 'PUT' }, token),
  unfollow: (userId, token) =>
    mediaFlow(`/me/following/${encodeURIComponent(userId)}`, { method: 'DELETE' }, token),
  acceptFollowRequest: (userId, token) =>
    mediaFlow(`/me/follow-requests/${encodeURIComponent(userId)}`, { method: 'PUT' }, token),
  rejectFollowRequest: (userId, token) =>
    mediaFlow(`/me/follow-requests/${encodeURIComponent(userId)}`, { method: 'DELETE' }, token),
  getMentionableFriends: async (token) => (await mediaFlow('/me/friends?limit=50', {}, token)).items,
  getFriendsPage: (token, { cursor, signal } = {}) => mediaFlow('/me/friends' + toQuery({ cursor }), { signal }, token),
};
