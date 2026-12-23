import { expect, ready, test } from './fixtures'
import { loadFixtures } from './real'
import type { Page } from '@playwright/test'

const fx = loadFixtures()

/** Presses Tab until `target` has focus, failing after `max` presses. */
async function tabTo(page: Page, target: ReturnType<Page['locator']>, max = 40) {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return
    await page.keyboard.press('Tab')
  }
  await expect(target).toBeFocused()
}

test.describe('keyboard only', () => {
  // Focus bugs must not hide behind a retry.
  test.describe.configure({ retries: 0 })
  test.use({ viewport: { width: 1440, height: 900 } })

  test('nav: skip link, open Live with Enter, tab into the cards, follow "Check an address"', async ({ page }) => {
    await page.goto('/')
    await ready(page)
    await page.keyboard.press('Tab')
    const skip = page.getByRole('link', { name: 'Skip to content' })
    await expect(skip).toBeFocused()
    await expect(skip).toBeVisible()

    const nav = page.getByRole('navigation', { name: 'Primary' })
    const live = nav.getByRole('button', { name: 'Live' })
    await tabTo(page, live)
    // Closed menu: the next stop is the header CTA, and the h1 is not focusable before any navigation.
    await page.keyboard.press('Tab')
    await expect(nav.getByRole('link', { name: 'Check an address' })).toBeFocused()
    expect(await page.locator('main h1').getAttribute('tabindex')).toBeNull()
    await page.keyboard.press('Shift+Tab')
    await expect(live).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(live).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Tab')
    // The first card of the Live menu, not of a menu animating out.
    const firstCard = page.locator('#mega').getByRole('link', { name: /Radar feed/ })
    await expect(firstCard).toBeFocused()
    // Shift+Tab from the first card returns to its trigger.
    await page.keyboard.press('Shift+Tab')
    await expect(live).toBeFocused()
    await page.keyboard.press('Tab')
    const check = page.locator('#mega').getByRole('link', { name: /Check an address/ })
    await tabTo(page, check, 6)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/check$/)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  })

  test('/check: fill and submit with the keyboard', async ({ page }) => {
    await page.goto('/check')
    await ready(page)
    const sender = page.getByLabel(/Your address/)
    await tabTo(page, sender)
    await page.keyboard.type(fx.block.sender)
    await page.keyboard.press('Tab')
    await expect(page.getByLabel(/^Recipient/)).toBeFocused()
    await page.keyboard.type(fx.block.poisoner)
    // Enter in a field submits the form.
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { level: 2, name: /Do not send to this address/ })).toBeVisible({ timeout: 45_000 })
    // The submit button is reachable and focus is visible on it.
    const run = page.getByRole('button', { name: 'Run check' })
    await tabTo(page, run)
    const outline = await run.evaluate((el) => {
      const s = getComputedStyle(el)
      return `${s.outlineStyle} ${s.outlineWidth} ${s.boxShadow}`
    })
    expect(outline).not.toBe('none 0px none')
  })

  test('/radar: switch tabs with the keyboard', async ({ page }) => {
    await page.goto('/radar')
    await ready(page)
    const campaigns = page.getByRole('tab', { name: 'Campaigns' })
    await tabTo(page, campaigns)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/tab=campaigns/)
    await expect(campaigns).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('a[href^="/radar/campaign/"]').first()).toBeVisible()
    const poisoners = page.getByRole('tab', { name: 'Poisoners' })
    await tabTo(page, poisoners)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/tab=poisoners/)
    await expect(poisoners).toHaveAttribute('aria-selected', 'true')
    // Open a poisoner from the keyboard.
    const first = page.locator('a[href^="/radar/poisoner/G"]').first()
    await tabTo(page, first)
    const href = await first.getAttribute('href')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`${href}$`))
  })
})
