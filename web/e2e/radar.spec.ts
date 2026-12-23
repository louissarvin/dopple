import { SHOTS, expect, near, ready, test } from './fixtures'
import { api, loadFixtures } from './real'

const fx = loadFixtures()

test.describe('/radar', () => {
  test('stats render real numbers', async ({ page }) => {
    await page.goto('/radar')
    await ready(page)
    const card = page.locator('div', { has: page.getByText('Events in 24 hours', { exact: true }) }).last()
    await expect(card.locator('.sr-only').first()).toHaveText(/\d/)
    const stats = await api<{ events: { last24h: number }; campaigns: number }>('/v1/stats')
    const n = Number(((await card.locator('.sr-only').first().textContent()) ?? '').replace(/\D/g, ''))
    expect(near(n, stats.events.last24h), `${n} vs ${stats.events.last24h}`).toBe(true)
  })

  test('events list paginates with the cursor', async ({ page }) => {
    await page.goto('/radar')
    await ready(page)
    // The events card is the one with "Load more"; "On chain now" above it is a separate list.
    const card = page
      .locator('div', { has: page.getByRole('button', { name: 'Load more' }) })
      .filter({ has: page.locator('ul.divide-y') })
      .last()
    const rows = card.locator('ul.divide-y > li')
    await expect(rows.first()).toBeVisible()
    await expect(rows).toHaveCount(20)
    // Rows are keyed by their dust tx link; relative times tick, so text is not stable.
    const ids = () =>
      rows.evaluateAll((lis) =>
        lis.map((li) => li.querySelector('a[href*="/tx/"]')?.getAttribute('href') ?? ''),
      )
    const first20 = await ids()
    await page.getByRole('button', { name: 'Load more' }).click()
    await expect(rows).toHaveCount(40)
    const all = await ids()
    expect(all.slice(0, 20)).toEqual(first20)
    expect(all.every(Boolean)).toBe(true)
    expect(new Set(all).size).toBeGreaterThan(20)
    await page.screenshot({ path: `${SHOTS}radar-events-1440.png` })
  })

  test('campaigns and poisoners tabs', async ({ page }) => {
    await page.goto('/radar')
    await ready(page)
    await page.getByRole('tab', { name: 'Campaigns' }).click()
    await expect(page).toHaveURL(/tab=campaigns/)
    await expect(page.getByRole('tab', { name: 'Campaigns' })).toHaveAttribute('aria-selected', 'true')
    const campaigns = await api<{ items: Array<{ id: string }> }>('/v1/campaigns?limit=20')
    await expect(page.locator(`a[href="/radar/campaign/${campaigns.items[0].id}"]`)).toBeVisible()
    await page.getByRole('tab', { name: 'Poisoners' }).click()
    await expect(page).toHaveURL(/tab=poisoners/)
    await expect(page.locator('a[href^="/radar/poisoner/G"]').first()).toBeVisible()
    await expect(page.locator('a[href^="/radar/poisoner/G"]')).toHaveCount(20)
  })

  test('poisoner detail route with a real listed address', async ({ page }) => {
    await page.goto(`/radar/poisoner/${fx.poisonerDetail}`)
    await ready(page)
    await expect(page.getByText(fx.poisonerDetail.slice(4, -4)).first()).toBeVisible({ timeout: 45_000 })
    await expect(page.getByText(/listed/i).first()).toBeVisible()
    await page.screenshot({ path: `${SHOTS}radar-poisoner-1440.png`, fullPage: true })
  })

  test('campaign detail route with a real id', async ({ page }) => {
    test.skip(!fx.campaignId, 'no campaigns')
    await page.goto(`/radar/campaign/${fx.campaignId}`)
    await ready(page)
    await expect(page.getByText(fx.campaignId.slice(4, -4)).first()).toBeVisible({ timeout: 45_000 })
    await page.screenshot({ path: `${SHOTS}radar-campaign-1440.png`, fullPage: true })
  })

  test('unknown poisoner shows a not found state, not a crash', async ({ page }) => {
    await page.goto('/radar/poisoner/GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF')
    await ready(page)
    await expect(page.getByText(/not found|no record|not in the feed|never/i).first()).toBeVisible({ timeout: 45_000 })
  })
})
