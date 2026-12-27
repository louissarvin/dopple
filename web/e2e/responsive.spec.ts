import { SHOTS, expect, ready, test } from './fixtures'
import { loadFixtures } from './real'
import type { Page } from '@playwright/test'

const fx = loadFixtures()
const ROUTES: Array<[string, string]> = [
  ['landing', '/'],
  ['check-empty', '/check'],
  ['check', `/check?sender=${fx.go.sender}&destination=${fx.go.destination}`],
  ['radar', '/radar'],
  ['radar-campaigns', '/radar?tab=campaigns'],
  ['radar-poisoners', '/radar?tab=poisoners'],
  ['radar-poisoner', `/radar/poisoner/${fx.poisonerDetail}`],
  ['radar-campaign', `/radar/campaign/${fx.campaignId}`],
  ['protect', '/protect'],
  ['agents', '/agents'],
]

const overflow = (page: Page) =>
  page.evaluate(() => {
    const w = document.documentElement.clientWidth
    const wide = [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((el) => {
        const r = el.getBoundingClientRect()
        if (r.width === 0 || r.right <= w + 1) return false
        // Clipped by an overflow container (marquees, snap rows) is fine.
        for (let p = el.parentElement; p; p = p.parentElement) {
          const s = getComputedStyle(p)
          if (s.overflowX !== 'visible' && p.getBoundingClientRect().right <= w + 1) return false
        }
        return true
      })
      .slice(0, 5)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className.toString().slice(0, 60)}`)
    return { scroll: document.documentElement.scrollWidth - w, wide }
  })

test.describe('390 px', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  for (const [name, path] of ROUTES) {
    test(`${name} has no horizontal overflow`, async ({ page }) => {
      await page.goto(path)
      await ready(page)
      await page.waitForLoadState('networkidle').catch(() => {})
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 600) {
          window.scrollTo(0, y)
          await new Promise((r) => setTimeout(r, 60))
        }
        window.scrollTo(0, 0)
      })
      const o = await overflow(page)
      expect(o.scroll, JSON.stringify(o.wide)).toBeLessThanOrEqual(0)
      expect(o.wide).toEqual([])
      await page.screenshot({ path: `${SHOTS}${name}-390.png`, fullPage: true })
    })
  }

  test('mobile menu opens and lists the same links', async ({ page }) => {
    await page.goto('/')
    await ready(page)
    await page.getByRole('button', { name: 'Open menu' }).click()
    await expect(page.locator('#mobile-nav')).toBeVisible()
    await expect(page.locator('#mobile-nav a').first()).toBeVisible()
    await page.getByRole('button', { name: 'Close menu' }).click()
    await expect(page.locator('#mobile-nav')).toBeHidden()
  })
})

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' })
  for (const [name, path] of ROUTES) {
    test(`${name} renders all content`, async ({ page, consoleErrors }) => {
      await page.goto(path)
      await ready(page)
      await expect(page.locator('h1').first()).toBeVisible()
      // Every text block is visible once it is in the middle of the viewport (no entrance animation left pending).
      const hidden = await page.evaluate(async () => {
        const frame = () => new Promise((r) => requestAnimationFrame(r))
        const out: Array<string> = []
        const els = [...document.querySelectorAll<HTMLElement>('main h1, main h2, main h3, main p')]
          .filter((el) => el.offsetParent !== null && el.textContent.trim())
        for (const el of els) {
          el.scrollIntoView({ block: 'center' })
          const faded = () => {
            // A loading line replaced by data is gone, not hidden.
            if (!el.isConnected) return false
            for (let n: HTMLElement | null = el; n; n = n.parentElement)
              if (Number(getComputedStyle(n).opacity) < 0.05) return true
            return false
          }
          // Allow up to 1.5 s for opacity-only transitions, which reduced motion keeps.
          let tries = 0
          while (faded() && tries++ < 90) await frame()
          if (faded()) out.push(el.textContent.trim().slice(0, 60))
        }
        return out.slice(0, 5)
      })
      expect(hidden).toEqual([])
      expect(consoleErrors).toEqual([])
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.screenshot({ path: `${SHOTS}${name}-reduced-1440.png` })
    })
  }
})
