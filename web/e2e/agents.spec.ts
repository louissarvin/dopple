import { expect, ready, test } from './fixtures'

test.describe('/agents', () => {
  test('renders the step plan with the three expected refusals and an enabled Run button', async ({
    page,
  }) => {
    await page.goto('/agents')
    await ready(page)
    await expect(page.locator('main h1')).toHaveText(
      /Watch an agent wallet say no/,
    )
    const rows = page.locator('li[data-step]')
    await expect(rows).toHaveCount(12)
    await expect(
      page.locator('li[data-step][data-status="pending"]'),
    ).toHaveCount(12)
    for (const code of ['#3903', '#3221', '#3930']) {
      await expect(
        page.locator('li[data-step]', { hasText: code }),
      ).toHaveCount(1)
    }
    // The policy order is stated plainly next to the poisoner step.
    await expect(page.locator('li[data-step="payPoisoner"]')).toContainText(
      'the allowlist runs first',
    )
    await expect(
      page.getByRole('button', { name: 'Run on testnet' }),
    ).toBeEnabled()
    const order = page.getByTestId('policy-order').locator('li')
    await expect(order).toHaveText([
      /Doppel allowlist/,
      /OpenZeppelin threshold/,
      /Doppel policy/,
      /OpenZeppelin spending limit/,
    ])
  })

  test('re-checks the 13 recorded transactions against testnet', async ({
    page,
  }) => {
    await page.goto('/agents')
    await ready(page)
    const rows = page.locator('#proofs li[data-verdict]')
    await expect(rows).toHaveCount(13, { timeout: 90_000 })
    const verdicts = await rows.evaluateAll((els) =>
      els.map((e) => e.getAttribute('data-verdict')),
    )
    for (const v of verdicts) expect(['match', 'status-only']).toContain(v)
    const hrefs = await rows
      .locator('a')
      .evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''))
    expect(hrefs).toHaveLength(13)
    for (const h of hrefs)
      expect(h).toMatch(
        /^https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[0-9a-f]{64}$/,
      )
    await expect(
      page.getByTestId('proofs-agent-wallet').locator('li'),
    ).toHaveCount(5)
    await expect(
      page.getByTestId('proofs-allowlist').locator('li'),
    ).toHaveCount(7)
    await expect(page.getByTestId('proofs-x402').locator('li')).toHaveCount(1)
  })

  test('shows four snippets with copy buttons', async ({ page }) => {
    await page.goto('/agents')
    await ready(page)
    const blocks = page.locator('#integrate [data-snippet]')
    await expect(blocks).toHaveCount(4)
    await expect(blocks.getByRole('button', { name: 'Copy code' })).toHaveCount(
      4,
    )
    await expect(blocks.first()).toContainText('doppelX402')
  })

  test('the Developers menu opens the page', async ({ page }) => {
    await page.goto('/')
    await ready(page)
    await page
      .getByRole('navigation', { name: 'Primary' })
      .getByRole('button', { name: 'Developers' })
      .hover()
    await page
      .locator('#mega')
      .getByRole('link', { name: /Agent wallet/ })
      .click()
    await expect(page).toHaveURL(/\/agents$/)
    await expect(page.locator('main h1')).toHaveText(
      /Watch an agent wallet say no/,
    )
  })

  test('does not load the runner until Run is pressed', async ({ page }) => {
    const chunks: Array<string> = []
    page.on('request', (r) => {
      if (/runner\.client|chain\.client/.test(r.url())) chunks.push(r.url())
    })
    await page.goto('/agents')
    await ready(page)
    await page
      .waitForLoadState('networkidle', { timeout: 60_000 })
      .catch(() => {})
    expect(chunks).toEqual([])
  })
})
