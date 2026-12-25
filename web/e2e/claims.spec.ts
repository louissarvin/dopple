/// <reference types="node" />
import { execFileSync } from 'node:child_process'
import { expect, ready, test } from './fixtures'
import { readRepoJson, testnet } from './real'

interface Census {
  totals: {
    losses: { events: number; ops: number; xlm: string }
    byTier: Record<string, { events: number }>
  }
  losses: Array<{ sender: string }>
}
interface Verified {
  summary: { byInput: Record<string, { claims: number; verified: number; failed: number; xlmVerified: string }> }
}

const fmtXlm = (x: string) =>
  Number(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

test.describe('landing loss claims match the evidence files', () => {
  test('numbers equal evidence/census/full/results.json and evidence/datalake/verified.json', async ({ page }) => {
    const census = readRepoJson<Census>('evidence/census/full/results.json')
    const verified = readRepoJson<Verified>('evidence/datalake/verified.json').summary.byInput['evidence/census/full/results.json']
    const losses = census.totals.losses.events
    const ops = census.totals.losses.ops
    const wallets = new Set(census.losses.map((l) => l.sender)).size
    const suffix = Object.entries(census.totals.byTier).find(([k]) => /suffix/i.test(k))![1].events
    const strong = Object.entries(census.totals.byTier).find(([k]) => /STRONG/.test(k))![1].events
    // The data-lake re-verification must cover every census op with the same total.
    expect(verified.claims).toBe(ops)
    expect(verified.verified).toBe(ops)
    expect(verified.failed).toBe(0)
    expect(verified.xlmVerified).toBe(census.totals.losses.xlm)
    expect(census.losses).toHaveLength(losses)

    await page.goto('/')
    await ready(page)
    const xlm = page.getByText(`${fmtXlm(census.totals.losses.xlm)} XLM`, { exact: true })
    await xlm.scrollIntoViewIfNeeded()
    await expect(xlm).toBeVisible()
    await expect(page.getByText(`Losses verified, ${verified.verified} of ${ops} operations`)).toBeVisible()
    await expect(page.getByText(new RegExp(`^${losses} losses from ${wallets} wallets`))).toBeVisible()
    await expect(page.getByText(`${suffix} of ${losses}`, { exact: true })).toBeVisible()
    await expect(page.getByText(new RegExp(`would have caught ${strong}$`))).toBeVisible()
  })
})

test.describe('/protect Stellar Registry cards match deployments/testnet.json', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

  test('names, rgstry links, ids and copy commands', async ({ page }) => {
    // The web app links the policy and registry; the agent-wallet allowlist is named too but not shown here.
    const shown = ['unverified/doppel-policy', 'unverified/doppel-registry']
    const entries = Object.entries(testnet.stellarRegistry.contracts).filter(([name]) => shown.includes(name))
    expect(entries.length).toBe(2)
    await page.goto('/protect')
    await ready(page)
    for (const [name, { id }] of entries) {
      const link = page.getByRole('link', { name, exact: true })
      await link.scrollIntoViewIfNeeded()
      await expect(link).toHaveAttribute('href', `https://testnet.rgstry.xyz/contracts/${name}`)
      // The card that names it shows the same contract id and the resolve command for that name.
      const card = page.locator('div', { has: link }).filter({ hasText: id }).last()
      await expect(card).toContainText(id)
      const cmd = `stellar registry fetch-contract-id ${name} --network testnet`
      await expect(card.locator('code', { hasText: cmd })).toBeVisible()
      await card.getByRole('button', { name: 'Copy resolve command' }).click()
      await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible()
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(cmd)
      // When the stellar CLI is installed, resolve the name on testnet and compare.
      let resolved: string | null = null
      try {
        resolved = execFileSync('stellar', ['registry', 'fetch-contract-id', name, '--network', 'testnet'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 60_000,
        }).trim().split('\n').at(-1)!
      } catch {
        test.info().annotations.push({ type: 'note', description: `stellar CLI unavailable, ${name} not resolved on chain` })
      }
      if (resolved !== null) expect(resolved).toBe(id)
    }
  })
})
