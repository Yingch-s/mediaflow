import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { fixture } from './settings'
import { checked, login, publishFixture } from './feed-fixtures'

async function expectPlayback(page: Page, item: { title: string; videoId: string }) {
  const player = page.getByLabel(`播放 ${item.title}`, { exact: true })
  await expect(player).toBeVisible()
  await page.waitForFunction(id => performance.getEntriesByName('mediaflow:watch:first-frame')
    .some(entry => (entry as PerformanceMeasure).detail === id), item.videoId)
  await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.paused)).toBe(false)
  await expect(page.locator('video[aria-label^="播放 "]')).toHaveCount(1)
}

test('three sample clips play on the mobile home feed and withdrawal updates it @feed-demo', async ({ browser, request, baseURL }) => {
  const creator = await login(request)
  const suffix = randomUUID().slice(0, 6)
  const bars = await publishFixture(request, creator, `Feed 样片 · 彩条 ${suffix}`, fixture('feed-bars.mp4'))
  const motion = await publishFixture(request, creator, `Feed 样片 · 运动图形 ${suffix}`, fixture('feed-motion.mp4'))
  const color = await publishFixture(request, creator, `Feed 样片 · 彩色网格 ${suffix}`, fixture('preview.mp4'))
  const mobile = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  try {
    const page = await mobile.newPage()
    const touch = await mobile.newCDPSession(page)
    const swipeUp = async () => {
      const feed = page.locator('.snap-y')
      await expect(feed).toBeVisible()
      const destination = await feed.evaluate((element) =>
        element.scrollTop + element.querySelector<HTMLElement>('[data-feed-index]')!.offsetHeight)
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 180, y: 725 }] })
      for (let y = 669; y >= 109; y -= 56) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 180, y }] })
        await new Promise(resolve => setTimeout(resolve, 55))
      }
      // Let the gesture settle before lifting so the synthetic drag does not become a fling.
      await new Promise(resolve => setTimeout(resolve, 160))
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect.poll(() => feed.evaluate((element, target) => Math.abs(element.scrollTop - target), destination))
        .toBeLessThanOrEqual(2)
    }
    await page.goto('/')
    await expectPlayback(page, color)
    await expect(page.locator('.vibely-feed-caption-overlay')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    const latestTab = page.getByRole('button', { name: '最新发布', exact: true })
    const followingTab = page.getByRole('button', { name: '已关注', exact: true })
    await expect(latestTab).toHaveAttribute('aria-pressed', 'true')
    await followingTab.click()
    await expect(page).toHaveURL('/following')
    await expect(followingTab).toHaveAttribute('aria-pressed', 'true')
    await latestTab.click()
    await expect(page).toHaveURL('/')
    await expectPlayback(page, color)
    await swipeUp()
    await expectPlayback(page, motion)
    await swipeUp()
    await expectPlayback(page, bars)

    const publication = `/api/v1/videos/${color.videoId}/publication`
    await checked(await request.delete(publication, { headers: creator }))
    try {
      expect((await request.get(`/api/v1/feed/${color.videoId}/playback`)).status()).toBe(404)
      await page.reload()
      await expectPlayback(page, motion)
      await expect(page.getByRole('heading', { name: color.title, exact: true })).toHaveCount(0)
    } finally {
      await checked(await request.put(publication, { headers: creator }))
    }
  } finally {
    await mobile.close()
  }
})
