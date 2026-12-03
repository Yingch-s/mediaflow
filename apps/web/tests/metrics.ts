import type { APIRequestContext } from '@playwright/test'
import { checked } from './feed-fixtures'
import { apiURL } from './settings'

export const detailMeter = 'mediaflow.video.detail.cache.requests'
export const pendingMeter = 'mediaflow.interactions.outbox.pending'

export async function meter(api: APIRequestContext, headers: Record<string, string>, name: string, tag?: string) {
  const response = await api.get(`${apiURL}/actuator/metrics/${name}`, { headers, params: tag ? { tag } : undefined })
  try {
    const metric = await checked<{ measurements: Array<{ statistic: string; value: number }> }>(response)
    return Object.fromEntries(metric.measurements.map(item => [item.statistic, item.value]))
  } finally {
    await response.dispose()
  }
}
