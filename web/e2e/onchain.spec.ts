import { expect, ready, test } from './fixtures'
import { POLICY, REGISTRY, addr, loadFixtures, reportedEventsOf, testnet, view } from './real'
import type { Locator, Page } from '@playwright/test'

const fx = loadFixtures()
const int = (n: number) => n.toLocaleString('en-US')

interface Threat {
  expires: number
  first_seen: number
  last_seen: number
  variant: number
}

// `has` locators are resolved against each candidate, so they must not be chained off the scope.
const dd = (page: Page, label: string, scope: Locator | Page = page) =>
  scope.locator('div', { has: page.locator('dt', { hasText: new RegExp(`^${label}$`) }) }).last().locator('dd')

async function expectThreatMatchesRpc(page: Page, address: string) {
  const t = (await view(REGISTRY, 'threat', [addr(address)])) as Threat | null
  expect(t, `${address} has no live threat() entry`).not.toBeNull()
  await expect(dd(page, 'Listed until')).toContainText(`ledger ${int(t!.expires)}`, { timeout: 45_000 })
  await expect(dd(page, 'First seen')).toContainText(`ledger ${int(t!.first_seen)}`)
  // last_seen can move between the page read and ours when the attestor re-reports.
  await expect(dd(page, 'Last seen')).toContainText(/ledger [\d,]+/)
  await expect(dd(page, 'Variant')).not.toBeEmpty()
}

test.describe('on-chain reads cross-checked against Stellar RPC', () => {
  test('/check BLOCK shows threat() details equal to RPC', async ({ page }) => {
    await page.goto(`/check?sender=${fx.block.sender}&destination=${fx.block.poisoner}`)
    await ready(page)
    await expect(page.getByRole('heading', { level: 2, name: /Do not send to this address/ })).toBeVisible({ timeout: 45_000 })
    await expectThreatMatchesRpc(page, fx.block.poisoner)
  })

  test('poisoner page shows threat() details equal to RPC', async ({ page }) => {
    await page.goto(`/radar/poisoner/${fx.poisonerDetail}`)
    await ready(page)
    await expectThreatMatchesRpc(page, fx.poisonerDetail)
  })

  test('/radar "On chain now" rows are real report transactions', async ({ page }) => {
    await page.goto('/radar')
    await ready(page)
    const card = page.locator('div', { has: page.getByRole('heading', { name: 'On chain now' }) }).last()
    await card.scrollIntoViewIfNeeded()
    const rows = card.locator('li')
    await expect(rows.first()).toBeVisible({ timeout: 60_000 })
    const row = rows.first()
    const href = (await row.getByRole('link').getAttribute('href')) ?? ''
    const hash = /\/tx\/([0-9a-f]{64})$/.exec(href)?.[1]
    expect(hash, href).toBeTruthy()
    expect(href).toBe(`https://stellar.expert/explorer/testnet/tx/${hash}`)
    const chain = await reportedEventsOf(hash!)
    expect(chain.status).toBe('SUCCESS')
    await expect(row).toContainText(`ledger ${int(chain.ledger)}`)
    await expect(row).toContainText(new RegExp(`Listed ${chain.count} address`))
  })

  test('/protect live contract settings equal RPC reads', async ({ page }) => {
    // Sequential, so the test does not add to the public RPC's preflight queue.
    const upgradeDelay = await view(POLICY, 'upgrade_delay')
    const policyRegistry = await view(POLICY, 'registry')
    const paused = await view(REGISTRY, 'is_paused')
    const delay = await view(REGISTRY, 'delay')
    const attestor = await view(REGISTRY, 'attestor')
    expect(policyRegistry).toBe(REGISTRY)
    expect(attestor).toBe(testnet.roles.attestor)
    await page.goto('/protect')
    await ready(page)
    const box = page.locator('div', { has: page.getByRole('heading', { name: 'Live contract settings' }) }).last()
    await box.scrollIntoViewIfNeeded()
    await expect(dd(page, 'Policy upgrade delay', box)).toHaveText(`${int(Number(upgradeDelay))} ledgers`, { timeout: 60_000 })
    await expect(dd(page, 'Registry delay', box)).toHaveText(`${int(Number(delay))} ledgers`)
    await expect(dd(page, 'Registry paused', box)).toHaveText(paused ? 'Yes' : 'No')
    await expect(dd(page, 'Policy reads registry', box).getByRole('link')).toHaveAttribute('href', `https://stellar.expert/explorer/testnet/contract/${REGISTRY}`)
    await expect(dd(page, 'Registry attestor', box).getByRole('link')).toHaveAttribute('href', `https://stellar.expert/explorer/testnet/account/${String(attestor)}`)
  })
})
