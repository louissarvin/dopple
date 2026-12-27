/// <reference types="node" />
// Live testnet: the real /agents page runs the whole demo in Chrome. Spends friendbot XLM only, so it is opt in:
//   E2E_AGENTS=1 E2E_PORT=3211 bun run test:agents:browser
import { rpc } from '@stellar/stellar-sdk'
import { expect, ready, test } from './fixtures'
import { RPC_URL } from './real'

test.describe('agent wallet run @live-testnet', () => {
  test.skip(
    !process.env.E2E_AGENTS,
    'live testnet test; run with bun run test:agents:browser',
  )

  test('Run lands the payments and shows the three refusals', async ({
    page,
  }) => {
    test.setTimeout(420_000)
    const hosts = new Set<string>()
    page.on('request', (r) => hosts.add(new URL(r.url()).host))

    await page.goto('/agents')
    await ready(page)
    await page.getByRole('button', { name: 'Run on testnet' }).click()
    await expect(
      page.getByRole('heading', { name: /^Done in \d+ s$/ }),
    ).toBeVisible({ timeout: 300_000 })

    const expected: Record<string, number> = {
      payPoisoner: 3903,
      overBudget: 3221,
      payStranger: 3930,
    }
    for (const [step, code] of Object.entries(expected)) {
      const row = page.locator(`li[data-step="${step}"]`)
      await expect(row).toHaveAttribute('data-status', 'refused')
      await expect(row).toContainText(`#${code}`)
      await expect(row).toContainText('Refused in simulation, not submitted')
      const href = await row
        .getByRole('link', { name: /Same refusal on chain/ })
        .getAttribute('href')
      expect(href).toMatch(/\/tx\/[0-9a-f]{64}$/)
    }

    const server = new rpc.Server(RPC_URL)
    const landed = page.locator('li[data-step][data-status="done"]')
    expect(await landed.count()).toBe(9)
    const hashes = await landed
      .locator('a[href*="/tx/"]')
      .evaluateAll((as) =>
        as.map(
          (a) =>
            /\/tx\/([0-9a-f]{64})$/.exec(a.getAttribute('href') ?? '')?.[1] ??
            '',
        ),
      )
    expect(hashes).toHaveLength(7)
    for (const h of hashes) {
      expect(h).toMatch(/^[0-9a-f]{64}$/)
      const tx = await server.getTransaction(h)
      expect(tx.status).toBe('SUCCESS')
      console.log(`[agents-browser] ${h} ${tx.status}`)
    }

    // Nothing secret leaves memory: no strkey seed in storage, the page text or any URL.
    const leaks = await page.evaluate(() => {
      const seed = /S[A-Z2-7]{55}/
      const stores = [localStorage, sessionStorage].flatMap((s) =>
        Object.entries(s).map(([k, v]) => `${k}=${v}`),
      )
      return [...stores, document.body.innerText, location.href].filter((t) =>
        seed.test(t),
      ).length
    })
    expect(leaks).toBe(0)
    expect([...hosts].filter((h) => !/^localhost:\d+$/.test(h))).toEqual(
      expect.arrayContaining([
        'friendbot.stellar.org',
        'soroban-testnet.stellar.org',
      ]),
    )
    console.log(`[agents-browser] hosts ${[...hosts].sort().join(', ')}`)
  })
})
