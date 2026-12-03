import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { liveApi, normalizeLive } from '@/features/live/api/liveApi.js'
import { LIVE_CONNECTION_STATE, LIVE_REALTIME, LIVE_ROOM_EVENT } from '@/features/live/constants/liveConstants.js'
import { createApiLiveRoomChannel } from '@/features/live/services/liveRoomChannel.js'

const LIVE_ID = '8f14e45f-ceea-467a-9b52-4f1c7c3f0a11'

describe('normalizeLive', () => {
  it('maps room status, owner and available interactions', () => {
    const live = normalizeLive({ id: LIVE_ID, title: 'Hello', category: 'FREEFIRE', status: 'CREATED',
      host: { id: 7, username: 'kien' }, isFollowing: true, allowComments: true, allowGifts: true, giftsAvailable: false })
    expect(live.status).toBe('SCHEDULED')
    expect(live.categoryId).toBe('freefire')
    expect(live.host).toMatchObject({ id: '7', displayName: 'kien', followedByViewer: true })
    expect(live.settings.allowGifts).toBe(false)
    expect(normalizeLive({ id: 'x', status: 'CANCELLED' }).status).toBe('ENDED')
  })
})

describe('API live room channel', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(liveApi, 'getComments').mockResolvedValue({ items: [], hasMore: false })
    vi.spyOn(liveApi, 'getStats').mockResolvedValue({ status: 'LIVE', viewerCount: 3, likeCount: 9, publishing: true })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('loads history, polls only newer comments and stops after the live ends', async () => {
    const onEvent = vi.fn()
    const onStateChange = vi.fn()
    liveApi.getComments.mockResolvedValueOnce({ items: [{ id: '41', text: 'hi', liveId: LIVE_ID }], hasMore: false })
    const channel = createApiLiveRoomChannel({ liveId: LIVE_ID, token: 'tkn' })
    channel.connect({ onEvent, onStateChange })
    await vi.advanceTimersByTimeAsync(0)
    expect(onStateChange).toHaveBeenLastCalledWith(LIVE_CONNECTION_STATE.CONNECTED)
    expect(onEvent).toHaveBeenCalledWith({ type: LIVE_ROOM_EVENT.COMMENT, payload: { id: '41', text: 'hi', liveId: LIVE_ID } })
    expect(onEvent).toHaveBeenCalledWith({ type: LIVE_ROOM_EVENT.VIEWER_COUNT, payload: { count: 3 } })
    liveApi.getStats.mockResolvedValueOnce({ status: 'ENDED', endReason: 'host', viewerCount: 0, likeCount: 9, publishing: false })
    await vi.advanceTimersByTimeAsync(LIVE_REALTIME.POLL_INTERVAL_MS * 3)
    expect(liveApi.getComments).toHaveBeenLastCalledWith(LIVE_ID, { afterId: 41 }, 'tkn')
    expect(onEvent).toHaveBeenCalledWith({ type: LIVE_ROOM_EVENT.STATUS, payload: { status: 'ENDED', reason: 'host' } })
    expect(liveApi.getStats).toHaveBeenCalledTimes(2)
    channel.disconnect()
  })

  it('uses public room reads for guests and keeps the client ID for submitted messages', async () => {
    vi.spyOn(liveApi, 'postComment').mockResolvedValue({ id: '9', text: 'yo', liveId: LIVE_ID })
    const channel = createApiLiveRoomChannel({ liveId: LIVE_ID, token: null })
    channel.connect({ onEvent: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)
    expect(liveApi.getStats).toHaveBeenCalledWith(LIVE_ID, null)
    channel.disconnect()
    const member = createApiLiveRoomChannel({ liveId: LIVE_ID, token: 'tkn' })
    const comment = await member.sendComment({ text: 'yo', clientId: 'c-9' })
    expect(liveApi.postComment).toHaveBeenCalledWith(LIVE_ID, 'yo', 'tkn', 'c-9')
    expect(comment).toMatchObject({ id: '9', clientId: 'c-9' })
  })
})
