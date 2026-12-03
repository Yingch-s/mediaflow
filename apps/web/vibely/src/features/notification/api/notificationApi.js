import { toQuery } from "@/shared/api/http.js";
import { request } from '@mediaflow/api';

export const notificationApi = {
  getNotifications: (token, { filter = "all", cursor, size = 20, signal } = {}) =>
    request(
      `/notifications${toQuery({
        filter: filter && filter !== "all" ? filter : undefined,
        cursor,
        size,
      })}`,
      { signal }, token,
    ),
  getSystemNotifications: (token, { filter = "all", cursor, size = 20 } = {}) =>
    request(
      `/notifications/system${toQuery({
        filter: filter && filter !== "all" ? filter : undefined,
        cursor,
        size,
      })}`,
      {}, token,
    ),
  getNotificationUnreadCount: (token, signal) =>
    request("/notifications/unread-count", { signal }, token),
  markNotificationRead: (notificationId, token) =>
    request(`/notifications/${encodeURIComponent(notificationId)}/read`, {
      method: "POST",
    }, token),
  markNotificationsRead: (ids, token) =>
    request("/notifications/read", {
      method: "POST",
      body: { ids: ids.map(Number) },
    }, token),
};
