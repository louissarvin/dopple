import { expect, ready, test } from './fixtures'
import { loadFixtures } from './real'

const fx = loadFixtures()
const ROUTES = [
  '/',
  '/check',
  `/check?sender=${fx.block.sender}&destination=${fx.block.poisoner}`,
  '/radar',
  '/radar?tab=campaigns',
  '/radar?tab=poisoners',
  `/radar/poisoner/${fx.poisonerDetail}`,
  `/radar/campaign/${fx.campaignId}`,
  '/protect',
  '/agents',
]

for (const path of ROUTES) {
  test(`no console errors on ${path.length > 60 ? path.slice(0, 60) : path}`, async ({ page, consoleErrors }) => {
    await page.goto(path)
    await ready(page)
    await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => {})
    await page.evaluate(async () => {
      for (let y = 0; y < document.body.scrollHeight; y += 700) {
        window.scrollTo(0, y)
        await new Promise((r) => setTimeout(r, 80))
      }
    })
    await page.waitForTimeout(1500)
    expect(consoleErrors).toEqual([])
  })
}
