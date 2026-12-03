import { request } from "@mediaflow/api";

export const reportApi = {
  reportVideo: (publicId, reason, token) =>
    request(`/feed/${encodeURIComponent(publicId)}/reports`, {
      method: "POST",
      body: { reason },
    }, token),
};
