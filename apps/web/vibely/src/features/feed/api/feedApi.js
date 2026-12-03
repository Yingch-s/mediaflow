import { discoveryPage } from '@/mediaflow/discoveryApi.js'

const publishedFeed = (options = {}) => discoveryPage('/feed', { ...options, token: options.startAt ? options.token : undefined })

export const feedApi = {
  getFeed: publishedFeed,
  getForYouFeed: publishedFeed,
  getFollowingFeed: (token, options = {}) => discoveryPage('/feed/following', { ...options, token }),
  getFriendsFeed: (token, options = {}) => discoveryPage('/feed/friends', { ...options, token }),
};
