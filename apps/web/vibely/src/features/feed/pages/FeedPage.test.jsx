import React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { FeedPage } from '@/features/feed/pages/FeedPage'
import { AuthContext } from '@/features/auth/store/auth-context'
import { MemoryRouter } from 'react-router-dom'

vi.mock('@mediaflow/auth', () => {
  const api = vi.fn().mockResolvedValue({ liked: false, bookmarked: false, likeCount: 0, bookmarkCount: 0 })
  return { useAuth: () => ({ api }) }
})

vi.mock('@/shared/api/client', () => ({
  apiClient: {
    getFeed: vi.fn(),

    getFollowingFeed: vi.fn(),
    getMyUploadedVideos: vi.fn(),
    getVideoMeState: vi.fn(),
    getComments: vi.fn(),
    likeVideo: vi.fn(),
    follow: vi.fn(),
    addComment: vi.fn(),
    reportVideo: vi.fn(),
    recordVideoView: vi.fn().mockResolvedValue(undefined),
  },
}))

/** jsdom không đo được layout — virtualizer không mount slide; render thẳng children. */
vi.mock('@/features/feed/components/VirtualizedFeed', () => ({
  VirtualizedFeed: function MockVirtualizedFeed({
    videos = [],
    activeIndex = 0,
    children,
  }) {
    return (
      <div data-testid="mock-virtualized-feed">
        {videos.map((video, index) => (
          <div key={video?.publicId ?? index} data-feed-index={index}>
            {children({
              video,
              index,
              loadMedia: true,
              isActive: index === activeIndex,
              visibilityRatio: index === activeIndex ? 1 : 0,
            })}
          </div>
        ))}
      </div>
    )
  },
}))

import { apiClient } from '@/shared/api/client'

describe('FeedPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.sessionStorage.clear()
    apiClient.getComments.mockResolvedValue([])
    apiClient.getFeed.mockResolvedValue({ items: [], hasNext: false, nextCursor: null })
    apiClient.getMyUploadedVideos.mockResolvedValue({ items: [], hasNext: false })
    apiClient.getVideoMeState.mockResolvedValue({ liked: false, bookmarked: false })
  })

  it('loads the latest public feed on mount', async () => {
    apiClient.getFeed.mockResolvedValue({
      items: [],
      page: 0,
      size: 5,
      total: 0,
      hasNext: false,
      sort: 'for-you',
    })
    apiClient.getFollowingFeed.mockResolvedValue({
      items: [],
      page: 0,
      size: 5,
      total: 0,
      hasNext: false,
      sort: 'following',
    })

    render(
      <MemoryRouter initialEntries={['/foryou']}>
        <AuthContext.Provider
          value={{
            token: 'token',
            refreshToken: 'refresh',
            user: null,
            login: vi.fn(),
            register: vi.fn(),
            refreshSession: vi.fn(),
            refreshProfile: vi.fn(),
            logout: vi.fn(),
            authReady: true,
          }}
        >
          <FeedPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(apiClient.getFeed).toHaveBeenCalled()
    })
  })

  it('keeps the left sidebar visible when the comments panel is open', async () => {
    apiClient.getFeed.mockResolvedValue({
      items: [
        {
          publicId: '018fc2c7-f2e9-7a41-b9d7-0123456789ab',
          authorId: 1,
          authorUsername: 'demo_creator',
          authorDisplayName: 'Demo',
          authorAvatarUrl: '',
          title: 'Clip test',
          description: '',
          videoUrl: 'https://example.com/clip.mp4',
          thumbnailUrl: '',
          audioUrl: '',
          audioTitle: '',
          likeCount: 0,
          commentCount: 0,
          bookmarkCount: 0,
          shareCount: 0,
          createdAt: '2026-01-01T12:00:00',
          status: 'READY',
          masterPlaylistUrl: null,
          durationSeconds: 10,
          processingError: null,
        },
      ],
      page: 0,
      size: 8,
      total: 1,
      hasNext: false,
      sort: 'latest',
    })

    render(
      <MemoryRouter initialEntries={['/foryou']}>
        <AuthContext.Provider
          value={{
            token: null,
            refreshToken: null,
            user: null,
            login: vi.fn(),
            register: vi.fn(),
            refreshSession: vi.fn(),
            refreshProfile: vi.fn(),
            logout: vi.fn(),
            authReady: true,
          }}
        >
          <FeedPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(screen.getAllByRole('navigation').length).toBeGreaterThan(0)
    })

    await userEvent.click(screen.getByRole('button', { name: 'Bình luận' }))

    expect(screen.getAllByRole('navigation').length).toBeGreaterThan(0)
    expect(screen.getAllByRole('complementary').length).toBeGreaterThan(0)
  })

  it('links the author avatar to the author profile', async () => {
    apiClient.getFeed.mockResolvedValue({
      items: [
        {
          publicId: '018fc2c7-f2e9-7a41-b9d7-0123456789ab',
          authorId: 1,
          authorUsername: 'demo_creator',
          authorDisplayName: 'Demo',
          authorAvatarUrl: '',
          title: 'Clip test',
          description: '',
          videoUrl: 'https://example.com/clip.mp4',
          thumbnailUrl: '',
          audioUrl: '',
          audioTitle: '',
          likeCount: 0,
          commentCount: 0,
          bookmarkCount: 0,
          shareCount: 0,
          createdAt: '2026-01-01T12:00:00',
          status: 'READY',
          masterPlaylistUrl: null,
          durationSeconds: 10,
          processingError: null,
        },
      ],
      page: 0,
      size: 8,
      total: 1,
      hasNext: false,
      sort: 'latest',
    })

    render(
      <MemoryRouter initialEntries={['/foryou']}>
        <AuthContext.Provider
          value={{
            token: null,
            refreshToken: null,
            user: null,
            login: vi.fn(),
            register: vi.fn(),
            refreshSession: vi.fn(),
            refreshProfile: vi.fn(),
            logout: vi.fn(),
            authReady: true,
          }}
        >
          <FeedPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    )

    const profileLink = await screen.findByRole('link', {
      name: /xem hồ sơ demo/i,
    })

    expect(profileLink).toHaveAttribute('href', '/@demo_creator')
  })

  it('hides the follow button after following the author', async () => {
    apiClient.getFeed.mockResolvedValue({
      items: [
        {
          publicId: '018fc2c7-f2e9-7a41-b9d7-0123456789ab',
          authorId: 7,
          authorUsername: 'demo_creator',
          authorDisplayName: 'Demo',
          authorAvatarUrl: '',
          title: 'Clip test',
          description: '',
          videoUrl: 'https://example.com/clip.mp4',
          thumbnailUrl: '',
          audioUrl: '',
          audioTitle: '',
          likeCount: 0,
          commentCount: 0,
          bookmarkCount: 0,
          shareCount: 0,
          createdAt: '2026-01-01T12:00:00',
          status: 'READY',
          masterPlaylistUrl: null,
          durationSeconds: 10,
          processingError: null,
        },
      ],
      page: 0,
      size: 8,
      total: 1,
      hasNext: false,
      sort: 'latest',
    })
    apiClient.follow.mockResolvedValue(null)

    render(
      <MemoryRouter initialEntries={['/foryou']}>
        <AuthContext.Provider
          value={{
            token: 'token',
            refreshToken: 'refresh',
            user: { id: 1, username: 'viewer' },
            login: vi.fn(),
            register: vi.fn(),
            refreshSession: vi.fn(),
            refreshProfile: vi.fn(),
            logout: vi.fn(),
            authReady: true,
          }}
        >
          <FeedPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    )

    const followBadge = await screen.findByRole('button', {
      name: /theo dõi demo/i,
    })

    await userEvent.click(followBadge)

    expect(apiClient.follow).toHaveBeenCalledWith(7, 'token')
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: /theo dõi demo/i }),
      ).not.toBeInTheDocument()
    })
  })

  it('keeps the plus badge hidden after returning to feed', async () => {
    const feedPayload = {
      items: [
        {
          publicId: '018fc2c7-f2e9-7a41-b9d7-0123456789ab',
          authorId: 7,
          authorUsername: 'demo_creator',
          authorDisplayName: 'Demo',
          authorAvatarUrl: '',
          title: 'Clip test',
          description: '',
          videoUrl: 'https://example.com/clip.mp4',
          thumbnailUrl: '',
          audioUrl: '',
          audioTitle: '',
          likeCount: 0,
          commentCount: 0,
          bookmarkCount: 0,
          shareCount: 0,
          createdAt: '2026-01-01T12:00:00',
          status: 'READY',
          masterPlaylistUrl: null,
          durationSeconds: 10,
          processingError: null,
        },
      ],
      page: 0,
      size: 8,
      total: 1,
      hasNext: false,
      sort: 'latest',
    }
    apiClient.getFeed.mockResolvedValue(feedPayload)
    apiClient.follow.mockResolvedValue(null)

    const authValue = {
      token: 'token',
      refreshToken: 'refresh',
      user: { id: 1, username: 'viewer' },
      login: vi.fn(),
      register: vi.fn(),
      refreshSession: vi.fn(),
      refreshProfile: vi.fn(),
      logout: vi.fn(),
      authReady: true,
    }

    const firstView = render(
      <MemoryRouter initialEntries={['/foryou']}>
        <AuthContext.Provider value={authValue}>
          <FeedPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    )

    await userEvent.click(
      await screen.findByRole('button', { name: /theo dõi demo/i }),
    )
    await waitFor(() => {
      expect(apiClient.follow).toHaveBeenCalledWith(7, 'token')
    })

    firstView.unmount()

    render(
      <MemoryRouter initialEntries={['/foryou']}>
        <AuthContext.Provider value={authValue}>
          <FeedPage />
        </AuthContext.Provider>
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(apiClient.getFeed.mock.calls.length).toBeGreaterThanOrEqual(2)
    })
    expect(
      screen.queryByRole('button', { name: /theo dõi demo/i }),
    ).not.toBeInTheDocument()
  })
})
