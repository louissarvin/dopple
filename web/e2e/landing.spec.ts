import { SHOTS, expect, near, ready, statValue, test } from './fixtures'
import { api } from './real'

interface Stats {
  events: { total: number }
  poisoners: { total: number }
  registry: { listed: number; onChain: { listed: number; exact: boolean } }
}

test.describe('landing', () => {
  test('live stats match GET /v1/stats', async ({ page }) => {
    await page.goto('/')
    await ready(page)
    const hero = page.locator('dl').first()
    await expect(hero.getByText('Events indexed')).toBeVisible()
    await expect(hero.locator('.sr-only').first()).toHaveText(/\d/, { timeout: 90_000 })
    const stats = await api<Stats>('/v1/stats')
    const events = await statValue(page, 'dl', 'Events indexed')
    const poisoners = await statValue(page, 'dl', 'Poisoners tracked')
    const listed = await statValue(page, 'dl', /^Listed on chain/)
    expect(near(events, stats.events.total), `${events} vs ${stats.events.total}`).toBe(true)
    expect(near(poisoners, stats.poisoners.total), `${poisoners} vs ${stats.poisoners.total}`).toBe(true)
    expect(near(listed, stats.registry.onChain.listed), `${listed} vs ${stats.registry.onChain.listed}`).toBe(true)
    expect(events).toBeGreaterThan(0)
    await page.screenshot({ path: `${SHOTS}landing-hero-1440.png` })
  })

  test('"Listed on chain" equals /v1/stats registry.onChain.listed', async ({ page }) => {
    await page.goto('/')
    await ready(page)
    await expect(page.locator('dl').first().locator('.sr-only').first()).toHaveText(/\d/, { timeout: 90_000 })
    // The attestor can list more between the page read and ours, so poll until both agree exactly.
    await expect
      .poll(
        async () => {
          const stats = await api<Stats>('/v1/stats')
          expect(stats.registry.onChain.exact).toBe(true)
          const shown = await statValue(page, 'dl', /^Listed on chain/)
          return shown === stats.registry.onChain.listed ? 'equal' : `${shown} vs ${stats.registry.onChain.listed}`
        },
        { timeout: 120_000, intervals: [2_000, 5_000, 10_000] },
      )
      .toBe('equal')
  })

  test('poisoning demo shows a real event with matching edges', async ({ page }) => {
    await page.goto('/')
    await ready(page)
    const head = page.getByRole('heading', { name: /Your own history becomes the weapon/ })
    await head.scrollIntoViewIfNeeded()
    const history = page.getByText(/^Wallet history for /)
    await expect(history).toBeVisible()
    const box = history.locator('xpath=../..')
    const real = (await box.locator('div', { has: page.getByText('Sent to', { exact: true }) }).first().locator('[translate="no"]').textContent())?.trim() ?? ''
    const fake = (await box.locator('div', { has: page.getByText(/^Received /) }).first().locator('[translate="no"]').textContent())?.trim() ?? ''
    expect(real).toMatch(/^G[A-Z2-7]{55}$/)
    expect(fake).toMatch(/^G[A-Z2-7]{55}$/)
    expect(fake).not.toBe(real)
    expect(fake.slice(0, 4)).toBe(real.slice(0, 4))
    expect(fake.slice(-4)).toBe(real.slice(-4))
    // The poisoner exists in the backend and one of its events imitates the shown address.
    const detail = await api<{ events: Array<{ imitates: string }> }>(`/v1/poisoners/${fake}`)
    expect(detail.events.some((e) => e.imitates === real)).toBe(true)
    await expect(box.getByRole('link', { name: 'payment' })).toHaveAttribute('href', /stellar\.expert\/explorer\/public\/tx\/[0-9a-f]{64}/)
    await expect(box.getByRole('link', { name: 'dust' })).toHaveAttribute('href', /stellar\.expert\/explorer\/public\/tx\/[0-9a-f]{64}/)
    await box.screenshot({ path: `${SHOTS}landing-poison-demo.png` })
  })

  test('mega menus open on hover and close on Escape and scroll', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await ready(page)
    const nav = page.getByRole('navigation', { name: 'Primary' })
    for (const label of ['Product', 'Developers', 'Live']) {
      const trigger = nav.getByRole('button', { name: label })
      await trigger.hover()
      await expect(trigger).toHaveAttribute('aria-expanded', 'true')
      await expect(page.locator('#mega a').first()).toBeVisible()
    }
    await page.locator('#mega').screenshot({ path: `${SHOTS}header-mega-live.png` })

    // Keyboard: Enter opens, Escape closes and returns focus to the trigger.
    await page.mouse.move(700, 800)
    const live = nav.getByRole('button', { name: 'Live' })
    await expect(live).toHaveAttribute('aria-expanded', 'false')
    await live.focus()
    await page.keyboard.press('Enter')
    await expect(live).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Escape')
    await expect(live).toHaveAttribute('aria-expanded', 'false')
    await expect(live).toBeFocused()

    await nav.getByRole('button', { name: 'Product' }).hover()
    await expect(nav.getByRole('button', { name: 'Product' })).toHaveAttribute('aria-expanded', 'true')
    await page.evaluate(() => window.scrollBy(0, 400))
    await expect(nav.getByRole('button', { name: 'Product' })).toHaveAttribute('aria-expanded', 'false')

    // Pointer leaving the header closes it too.
    await page.evaluate(() => window.scrollTo(0, 0))
    await nav.getByRole('button', { name: 'Developers' }).hover()
    await expect(nav.getByRole('button', { name: 'Developers' })).toHaveAttribute('aria-expanded', 'true')
    await page.mouse.move(700, 800)
    await expect(nav.getByRole('button', { name: 'Developers' })).toHaveAttribute('aria-expanded', 'false')
  })

  test('hover-opened menu dismisses with Escape (WCAG 1.4.13)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await ready(page)
    const trigger = page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Product' })
    await trigger.hover()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Escape')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false', { timeout: 5_000 })
  })

  test('menu cards link to real routes', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await ready(page)
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Live' }).hover()
    const hrefs = await page.locator('#mega a').evaluateAll((as) => as.map((a) => a.getAttribute('href')))
    expect(hrefs.length).toBeGreaterThan(0)
    for (const h of hrefs) expect(h).toMatch(/^(\/|https:\/\/)/)
  })

  test('page theme flips per section', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await ready(page)
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme ?? 'light')
    await expect.poll(theme).toBe('light')
    const center = async (selector: string) => {
      await page.locator(selector).first().evaluate((el) => {
        const r = el.getBoundingClientRect()
        window.scrollTo(0, window.scrollY + r.top + Math.min(r.height, window.innerHeight) / 2 - window.innerHeight / 2)
      })
    }
    await center('[data-page-theme="dark"]')
    await expect.poll(theme).toBe('dark')
    await page.screenshot({ path: `${SHOTS}landing-dark-section.png` })
    await center('[data-page-theme="accent"]')
    await expect.poll(theme).toBe('accent')
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect.poll(theme).toBe('light')
  })
})
