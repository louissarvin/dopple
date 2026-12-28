import { SHOTS, expect, ready, test } from './fixtures'
import { REGISTRY, api, check, findWarnPair, isListed, loadFixtures } from './real'
import type { Page } from '@playwright/test'

const fx = loadFixtures()

async function runCheck(page: Page, sender: string, destination: string) {
  await page.goto('/check')
  await ready(page)
  await page.getByLabel(/Your address/).fill(sender)
  await page.getByLabel(/^Recipient/).fill(destination)
  await page.getByRole('button', { name: 'Run check' }).click()
  return Date.now()
}

const verdictHeading = (page: Page, name: RegExp) =>
  page.getByRole('heading', { level: 2, name })

test.describe('/check', () => {
  test('BLOCK: listed poisoner imitating a past counterparty', async ({ page }) => {
    expect(await isListed(fx.block.poisoner)).toBe(true)
    await runCheck(page, fx.block.sender, fx.block.poisoner)
    await expect(verdictHeading(page, /Do not send to this address/)).toBeVisible({ timeout: 45_000 })
    await expect(page.getByText('KNOWN_POISONER')).toBeVisible()
    await expect(page.getByText('LOOKALIKE', { exact: true })).toBeVisible()
    // Lookalike card shows both addresses.
    await expect(page.getByRole('heading', { name: 'The lookalike match' })).toBeVisible()
    await expect(page.getByText(fx.block.imitates.slice(4, -4))).toBeVisible()
    // On-chain registry card agrees with the independent simulation.
    await expect(page.getByText('Listed as a poisoner')).toBeVisible({ timeout: 45_000 })
    await expect(page.getByRole('link', { name: `${REGISTRY.slice(0, 6)}\u2026${REGISTRY.slice(-4)}` })).toHaveAttribute('href', `https://stellar.expert/explorer/testnet/contract/${REGISTRY}`)
    // Evidence links point to the real transactions.
    await expect(page.getByRole('heading', { name: 'Evidence' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'the dust' }).first()).toHaveAttribute('href', /stellar\.expert\/explorer\/public\/tx\/[0-9a-f]{64}$/)
    const dustHrefs = await page.getByRole('link', { name: 'the dust' }).evaluateAll((as) => as.map((a) => a.getAttribute('href')))
    expect(dustHrefs.some((h) => h?.endsWith(fx.block.dustTx))).toBe(true)
    const realHrefs = await page.getByRole('link', { name: 'your payment' }).evaluateAll((as) => as.map((a) => a.getAttribute('href')))
    expect(realHrefs.some((h) => h?.endsWith(fx.block.realTx))).toBe(true)
    for (const a of await page.getByRole('link', { name: /the dust|your payment/ }).all())
      await expect(a).toHaveAttribute('rel', /noopener/)
    await page.screenshot({ path: `${SHOTS}check-block-1440.png`, fullPage: true })
  })

  test('GO: real prior counterparty from the sender history', async ({ page }) => {
    await runCheck(page, fx.go.sender, fx.go.destination)
    await expect(verdictHeading(page, /No lookalike or known threat found/)).toBeVisible({ timeout: 45_000 })
    await expect(page.getByText('KNOWN_COUNTERPARTY')).toBeVisible()
    await expect(page.getByText('Not listed', { exact: true }).first()).toBeVisible({ timeout: 45_000 })
    await page.screenshot({ path: `${SHOTS}check-go-1440.png`, fullPage: true })
  })

  test('WARN: detected, unconfirmed lookalike', async ({ page }) => {
    // The attestor may list the setup's candidate in the meantime (WARN becomes BLOCK), so re-check it now.
    let warn = fx.warn
    if (warn) {
      const now = await check(warn.sender, warn.destination).catch(() => null)
      if (now?.verdict !== 'WARN') warn = null
    }
    warn ??= await findWarnPair(fx.block.sender)
    test.skip(!warn, 'no DETECTED_UNCONFIRMED poisoner in the latest events')
    await runCheck(page, warn!.sender, warn!.destination)
    await expect(verdictHeading(page, /Pause and compare the full address/)).toBeVisible({ timeout: 45_000 })
    await expect(page.getByText('DETECTED_UNCONFIRMED')).toBeVisible()
    await expect(page.getByText('Detected, not confirmed')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Open this address on the radar' })).toHaveAttribute('href', `/radar/poisoner/${warn!.destination}`)
    await page.screenshot({ path: `${SHOTS}check-warn-1440.png`, fullPage: true })
  })

  test('auto-runs from ?sender=&destination=', async ({ page }) => {
    await page.goto(`/check?sender=${fx.block.sender}&destination=${fx.block.poisoner}`)
    await ready(page)
    await expect(page.getByLabel(/Your address/)).toHaveValue(fx.block.sender)
    await expect(verdictHeading(page, /Do not send to this address/)).toBeVisible({ timeout: 45_000 })
  })

  test('invalid input shows field errors and sends nothing', async ({ page }) => {
    let posted = 0
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().includes('_serverFn')) posted++
    })
    await runCheck(page, 'not-an-address', 'GBAD')
    await expect(page.getByRole('alert')).toHaveCount(2)
    await expect(page.getByLabel(/Your address/)).toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByLabel(/^Recipient/)).toHaveAttribute('aria-invalid', 'true')
    // A bad checksum is rejected too (last char changed).
    const bad = fx.block.poisoner.slice(0, -1) + (fx.block.poisoner.endsWith('A') ? 'B' : 'A')
    await page.getByLabel(/Your address/).fill(fx.block.sender)
    await page.getByLabel(/^Recipient/).fill(bad)
    await page.getByRole('button', { name: 'Run check' }).click()
    await expect(page.getByLabel(/^Recipient/)).toHaveAttribute('aria-invalid', 'true')
    expect(posted).toBe(0)
  })
})

// A wallet with heavy history. /v1/check took 44 to 103 s for it before the backend event-loop fix (Dec 24).
const ACTIVE = {
  sender: 'GBMQPBNAK76JE3WL2XIPJWLLRRF2GTHV6EZAFUHYVYULC26IHMO2OB4C',
  poisoner: 'GBFF6YDVPIRSA2QLCY3YYJUPJBMUVBXJRYPM7TL2ZKLPJKOJTUSBAQ63',
  counterparty: 'GBFFSKBDGVK5XURFLJIJAKJAWG2NNN3SW7NWAXBP2IZLJN4QOEPEAQ63',
}

test.describe('/check with an active sender', () => {
  // The lookalike and counterparty reasons come from payments this node indexed itself; a fresh node lacks this wallet's history.
  test.beforeAll(async () => {
    const r = await api<{ reasons: Array<{ code: string }> }>('/v1/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sender: ACTIVE.sender, destination: ACTIVE.counterparty }),
    }).catch(() => null)
    test.skip(!r?.reasons.some((x) => x.code === 'KNOWN_COUNTERPARTY'), 'this node has not indexed the pinned wallet history yet (fresh indexer)')
  })

  test('BLOCK answers inside the web timeout', async ({ page }) => {
    expect(await isListed(ACTIVE.poisoner), 'pinned poisoner is no longer listed on chain').toBe(true)
    const t0 = await runCheck(page, ACTIVE.sender, ACTIVE.poisoner)
    await expect(verdictHeading(page, /Do not send to this address/)).toBeVisible({ timeout: 20_000 })
    console.log(`[e2e] active sender BLOCK rendered ${Date.now() - t0} ms after Run check`)
    await expect(page.getByText('KNOWN_POISONER')).toBeVisible()
    await expect(page.getByText('LOOKALIKE', { exact: true })).toBeVisible()
    await expect(page.getByText('Listed as a poisoner')).toBeVisible({ timeout: 45_000 })
  })

  test('GO for its real counterparty', async ({ page }) => {
    await runCheck(page, ACTIVE.sender, ACTIVE.counterparty)
    await expect(verdictHeading(page, /No lookalike or known threat found/)).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText('KNOWN_COUNTERPARTY')).toBeVisible()
  })
})

test.describe('/check for a registry-listed destination', () => {
  test('BLOCK says "listed on chain" and shows the red ring', async ({ page }) => {
    expect(await isListed(fx.block.poisoner)).toBe(true)
    // The backend itself must attribute the listing to the on-chain registry.
    const res = await api<{ verdict: string; signals: { listed: boolean; listedSource: string | null; registry: { checked: boolean; listed: boolean | null } } }>(
      '/v1/check',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sender: fx.block.sender, destination: fx.block.poisoner }) },
    )
    expect(res.verdict).toBe('BLOCK')
    expect(res.signals.listedSource).toBe('registry')
    expect(res.signals.registry).toMatchObject({ checked: true, listed: true })

    await runCheck(page, fx.block.sender, fx.block.poisoner)
    const heading = verdictHeading(page, /Do not send to this address/)
    await expect(heading).toBeVisible({ timeout: 45_000 })
    await expect(page.getByText('Confirmed poisoner, listed on chain')).toBeVisible()
    const ring = await heading.evaluate((h) => {
      const card = h.closest('.ring-pulse')
      if (!card) return null
      const after = getComputedStyle(card, '::after')
      return { animation: after.animationName, color: after.borderTopColor, width: after.borderTopWidth, swatch: (() => {
        const probe = document.createElement('span')
        probe.style.color = 'var(--block)'
        card.appendChild(probe)
        const c = getComputedStyle(probe).color
        probe.remove()
        return c
      })() }
    })
    expect(ring, 'verdict card has no .ring-pulse').not.toBeNull()
    expect(ring!.animation).toBe('ring-in')
    expect(ring!.width).toBe('2px')
    expect(ring!.color).toBe(ring!.swatch)
  })
})

