import { SHOTS, expect, ready, test } from './fixtures'
import { POLICY, REGISTRY, isListed, testnet } from './real'

test.describe('/protect', () => {
  test('targets load and the listed recipient is listed on chain', async ({ page }) => {
    await page.goto('/protect')
    await ready(page)
    const poisonerRadio = page.getByRole('radio', { name: /A listed poisoner/ })
    await expect(poisonerRadio).toBeEnabled({ timeout: 60_000 })
    const label = page.locator('label', { has: poisonerRadio })
    const address = ((await label.locator('[translate="no"]').textContent()) ?? '').trim()
    expect(address).toMatch(/^G[A-Z2-7]{55}$/)
    expect(await isListed(address)).toBe(true)
    const safeLabel = page.locator('label', { has: page.getByRole('radio', { name: /A safe account/ }) })
    await expect(safeLabel).toContainText(testnet.roles.admin)
    expect(await isListed(testnet.roles.admin)).toBe(false)
    await expect(page.getByRole('button', { name: 'Connect wallet' })).toBeVisible()
    await page.screenshot({ path: `${SHOTS}protect-1440.png`, fullPage: true })
  })

  test('contract links point to deployments/testnet.json ids', async ({ page }) => {
    await page.goto('/protect')
    await ready(page)
    await expect(page.getByText(REGISTRY, { exact: true })).toBeVisible()
    await expect(page.getByText(POLICY, { exact: true })).toBeVisible()
    const hrefs = await page.getByRole('link', { name: 'View on Stellar Expert' }).evaluateAll((as) => as.map((a) => a.getAttribute('href')))
    expect(hrefs).toContain(`https://stellar.expert/explorer/testnet/contract/${REGISTRY}`)
    expect(hrefs).toContain(`https://stellar.expert/explorer/testnet/contract/${POLICY}`)
  })
})
