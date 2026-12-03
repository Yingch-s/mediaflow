import { liveApi } from '@/features/live/api/liveApi.js'
import { LIVE_CONNECTION_STATE, LIVE_REALTIME, LIVE_ROOM_EVENT, LIVE_STATUS } from '@/features/live/constants/liveConstants.js'
import { createMockLiveRoomChannel } from '@/features/live/mock/mockLiveRoomChannel.js'
import { LIVE_DATA_SOURCE, liveDataSource } from '@/features/live/services/liveService.js'

export function createApiLiveRoomChannel({ liveId, token }) {
  let listener = null
  let timer = 0
  let disposed = false
  let lastComment = 0
  const emit = (type, payload) => listener?.onEvent?.({ type, payload })
  const state = (value) => listener?.onStateChange?.(value)

  async function poll() {
    let ended = false
    let more = false
    try {
      const [history, stats] = await Promise.all([
        liveApi.getComments(liveId, lastComment ? { afterId: lastComment } : {}, token),
        liveApi.getStats(liveId, token),
      ])
      if (disposed) return
      for (const comment of history.items) {
        lastComment = Math.max(lastComment, Number(comment.id) || 0)
        emit(LIVE_ROOM_EVENT.COMMENT, comment)
      }
      more = history.hasMore
      emit(LIVE_ROOM_EVENT.VIEWER_COUNT, { count: stats.viewerCount })
      emit(LIVE_ROOM_EVENT.LIKE_COUNT, { likeCount: stats.likeCount })
      if (typeof stats.publishing === 'boolean') emit(LIVE_ROOM_EVENT.STREAM, { publishing: stats.publishing, allowComments: stats.allowComments })
      if (stats.status !== LIVE_STATUS.LIVE) emit(LIVE_ROOM_EVENT.STATUS, { status: stats.status, reason: stats.endReason })
      ended = stats.status === LIVE_STATUS.ENDED
      state(LIVE_CONNECTION_STATE.CONNECTED)
    } catch {
      state(LIVE_CONNECTION_STATE.ERROR)
    }
    if (!disposed && !ended) timer = setTimeout(poll, more ? 250 : LIVE_REALTIME.POLL_INTERVAL_MS)
  }

  return {
    connect(nextListener) {
      listener = nextListener
      state(LIVE_CONNECTION_STATE.CONNECTING)
      void poll()
    },
    async sendComment({ text, clientId }) {
      const comment = await liveApi.postComment(liveId, text, token, clientId)
      return { ...comment, clientId }
    },
    disconnect() {
      disposed = true
      listener = null
      clearTimeout(timer)
    },
  }
}

export function createLiveRoomChannel({ liveId, token, initialViewerCount }) {
  return liveDataSource === LIVE_DATA_SOURCE.API
    ? createApiLiveRoomChannel({ liveId, token })
    : createMockLiveRoomChannel({ liveId, initialViewerCount })
}
