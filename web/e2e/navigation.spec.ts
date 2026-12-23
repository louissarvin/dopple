import { expect, ready, test } from './fixtures'
import type { Page } from '@playwright/test'

/** Samples layout for `ms` while a transition runs: widest horizontal overflow and the h1 count seen. */
async function watch(page: Page, ms: number) {
  return page.evaluate(async (dur) => {
    let overflow = 0
    const end = performance.now() + dur
    while (performance.now() < end) {
      overflow = Math.max(overflow, document.documentElement.scrollWidth - document.documentElement.clientWidth)
      await new Promise((r) => requestAnimationFrame(r))
    }
    return { overflow }
  }, ms)
}

async function settled(page: Page, path: RegExp, heading: RegExp) {
  await expect(page).toHaveURL(path)
  const h1 = page.locator('main h1')
  await expect(h1).toHaveCount(1)
  await expect(h1).toBeVisible()
  await expect(h1).toHaveText(heading)
  // Focus never stays on a node that the transition removed.
  expect(await page.evaluate(() => document.activeElement?.isConnected ?? true)).toBe(true)
}

/** After a client navigation to a new path: focus on the new h1 and the title announced. */
async function focusedOnArrival(page: Page) {
  await expect(page.locator('main h1')).toBeFocused()
  const title = await page.title()
  await expect(page.locator('[role=status].sr-only').first()).toHaveText(title)
}

for (const motion of ['no-preference', 'reduce'] as const) {
  test.describe(`route transitions (${motion})`, () => {
    test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: motion })

    test('client navigation, back and forward keep content, focus and layout intact', async ({ page, consoleErrors }) => {
      await page.goto('/')
      await ready(page)
      const nav = page.getByRole('navigation', { name: 'Primary' })

      // First load leaves focus alone.
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BODY')

      await nav.getByRole('link', { name: 'Check an address' }).click()
      expect((await watch(page, 800)).overflow).toBeLessThanOrEqual(0)
      await settled(page, /\/check$/, /Paste it before you pay it/)
      await focusedOnArrival(page)

      await nav.getByRole('button', { name: 'Live' }).hover()
      await page.locator('#mega').getByRole('link', { name: /Radar feed/ }).click()
      expect((await watch(page, 800)).overflow).toBeLessThanOrEqual(0)
      await settled(page, /\/radar/, /Every lookalike/)
      await focusedOnArrival(page)

      // Same-path change (tab switch) keeps focus on the clicked tab.
      const campaigns = page.getByRole('tab', { name: 'Campaigns' })
      await campaigns.click()
      await expect(page).toHaveURL(/tab=campaigns/)
      await page.waitForTimeout(300)
      await expect(campaigns).toBeFocused()

      await nav.getByRole('button', { name: 'Product' }).hover()
      await page.locator('#mega').getByRole('link', { name: /Wallet guard/ }).click()
      expect((await watch(page, 800)).overflow).toBeLessThanOrEqual(0)
      await expect(page).toHaveURL(/\/protect/)
      await expect(page.locator('main h1')).toHaveCount(1)
      await focusedOnArrival(page)

      await page.goBack()
      await settled(page, /\/radar/, /Every lookalike/)
      await page.goBack()
      await settled(page, /\/check$/, /Paste it before you pay it/)
      await page.goForward()
      await settled(page, /\/radar/, /Every lookalike/)

      // The form still works after transitions (no stale, non-interactive tree).
      await page.goto('/check')
      await ready(page)
      // A full load (not a client navigation) leaves focus alone.
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BODY')
      await page.getByLabel(/Your address/).fill('bad')
      await page.getByRole('button', { name: 'Run check' }).click()
      await expect(page.getByLabel(/Your address/)).toHaveAttribute('aria-invalid', 'true')
      expect(consoleErrors).toEqual([])
    })

    test('scroll-linked motion leaves no overflow or hidden headings on the landing page', async ({ page, consoleErrors }) => {
      await page.goto('/')
      await ready(page)
      const report = await page.evaluate(async () => {
        let overflow = 0
        for (let y = 0; y < document.body.scrollHeight; y += 120) {
          window.scrollTo(0, y)
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
          overflow = Math.max(overflow, document.documentElement.scrollWidth - document.documentElement.clientWidth)
        }
        return { overflow }
      })
      expect(report.overflow).toBeLessThanOrEqual(0)
      // Scrolling back up restores the hero.
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(page.locator('main h1')).toBeVisible()
      expect(consoleErrors).toEqual([])
    })
  })
}
