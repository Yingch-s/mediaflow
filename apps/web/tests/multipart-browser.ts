import type { Page, Request, Response } from '@playwright/test'
import { minioOrigin } from './settings'

const signedPart = (url: URL) => url.origin === minioOrigin && url.searchParams.has('partNumber')

export const isPartPut = (request: Request) => request.method() === 'PUT' && signedPart(new URL(request.url()))
export const partNumber = (request: Request) => Number(new URL(request.url()).searchParams.get('partNumber'))

export async function payloadSizes(requests: Request[]) {
  return Promise.all(requests.map(async (request) => {
    const size = Number(await request.headerValue('content-length'))
    if (size <= 0 || !Number.isSafeInteger(size)) throw new Error('Missing payload length for a multipart PUT.')
    return size
  }))
}

export async function interruptAfterParts(page: Page, keep: number) {
  let release!: () => void
  const firstPartsStored = new Promise<void>((resolve) => { release = resolve })
  const stored: Request[] = []
  const record = (response: Response) => {
    if (isPartPut(response.request()) && response.ok()) {
      stored.push(response.request())
      if (stored.length === keep) release()
    }
  }
  page.on('response', record)
  await page.route(signedPart, async (route) => {
    if (isPartPut(route.request()) && partNumber(route.request()) > keep) {
      await firstPartsStored
      await route.abort('internetdisconnected').catch(() => {})
    } else {
      await route.continue()
    }
  })
  return async () => {
    release()
    await page.unrouteAll({ behavior: 'wait' })
    page.off('response', record)
    return stored
  }
}
