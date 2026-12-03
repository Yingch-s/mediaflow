import { request, toQuery } from "@/shared/api/http.js";
import { request as mediaFlow } from '@mediaflow/api'
import { discoveryPage, mediaFlowVideo } from '@/mediaflow/discoveryApi.js'

export const exploreApi = {
  getExploreCategories: () => request("/api/explore/categories"),
  getExploreTabs: async () => {
    const topics = await mediaFlow('/discovery/topics?limit=12')
    return topics.map(({ tag, videoCount }) => ({ slug: tag, name: `#${tag}`, kind: 'topic', videoCount }))
  },
  getExploreTrending: async () => ({
    items: (await mediaFlow('/discovery/trending?limit=50')).map(mediaFlowVideo),
    hasNext: false,
    nextCursor: null,
  }),
  getExploreTrendingTags: ({ windowDays = 7, limit = 20 } = {}) =>
    request(`/api/explore/trending-tags${toQuery({ windowDays, limit })}`),
  getExploreForYou: ({ cursor, size = 24, token } = {}) =>
    request(`/api/explore/for-you${toQuery({ cursor, size })}`, token ? { token } : {}),
  getExploreCategory: (slug, { cursor, size = 24 } = {}) =>
    request(`/api/explore/category/${encodeURIComponent(slug)}${toQuery({ cursor, size })}`),
  getExploreTopic: (slug, options) => discoveryPage(`/discovery/topics/${encodeURIComponent(slug)}`, options),
  searchExplore: (q, { cursor, size = 24 } = {}) =>
    request(`/api/explore/search${toQuery({ q, cursor, size })}`),
  getExploreRelated: (publicId, { size = 18 } = {}) =>
    request(`/api/explore/video/${encodeURIComponent(publicId)}/related${toQuery({ size })}`),
};
