import { toQuery } from "@/shared/api/http.js";
import { request as mediaFlow } from "@mediaflow/api";

const commentsPath = "/studio/comments";
const workComments = (videoId) => commentsPath + "/" + encodeURIComponent(videoId);
const commentPath = (videoId, id) => workComments(videoId) + "/" + encodeURIComponent(id);

export const studioApi = {
  getStudioChannelAnalytics: (token, { days = 7, signal } = {}) =>
    mediaFlow(`/studio/analytics${toQuery({ days })}`, { signal }, token),
  getStudioVideoAnalytics: (token, publicId, { days = 7, signal } = {}) =>
    mediaFlow(`/studio/analytics/videos/${encodeURIComponent(publicId)}${toQuery({ days })}`, { signal }, token),
  getStudioComments: (token, filters, signal) => mediaFlow(commentsPath + toQuery(filters), { signal }, token),
  replyStudioComment: (token, videoId, parentId, content, key) =>
    mediaFlow(workComments(videoId), { method: "POST", key, body: { parentId, content } }, token),
  removeStudioComment: (token, videoId, id) =>
    mediaFlow(commentPath(videoId, id), { method: "DELETE" }, token),
  heartStudioComment: (token, videoId, id, value) =>
    mediaFlow(commentPath(videoId, id) + "/heart", { method: value ? "PUT" : "DELETE" }, token),
  getStudioInspiration: (token, signal) => mediaFlow("/studio/inspiration", { signal }, token),
  getStudioInspirationSaved: (token, cursor, signal) =>
    mediaFlow("/me/bookmarks" + toQuery({ limit: 20, cursor }), { signal }, token),
  setStudioInspirationBookmark: (token, publicId, saved) =>
    mediaFlow(`/feed/${encodeURIComponent(publicId)}/bookmarks`, { method: saved ? "PUT" : "DELETE" }, token),
};
