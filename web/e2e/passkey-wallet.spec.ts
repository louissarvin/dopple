/// <reference types="node" />
// Live testnet: a passkey smart account created in the real page, the Doppel policy enforced on chain.
// Only the authenticator is virtual (CDP WebAuthn). Deploys, funding and fees are real, so it is opt in:
//   bun run test:passkey
import { rpc, xdr } from '@stellar/stellar-sdk'
import { landPolicyRefusal } from './failed-proof'
import { POLICY, RPC_URL, addr, isListed, testnet, view } from './real'
import { expect, ready, test } from './fixtures'

test.describe('passkey smart account @live-testnet', () => {
  test.skip(!process.env.E2E_PASSKEY, 'live testnet test; run with bun run test:passkey')

  test('creates a wallet, the policy rejects a poisoner, a safe payment confirms', async ({ page }) => {
    test.setTimeout(420_000)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    })

    await page.goto('/protect')
    await ready(page)
    const section = page.getByRole('region', { name: 'Passkey smart account' })
    await expect(section.getByRole('radio', { name: 'A listed poisoner' })).toHaveCount(0)

    await section.getByRole('button', { name: 'Create a passkey wallet' }).click()
    const walletLink = section.locator('a[href*="/contract/C"]').filter({ hasNotText: 'Doppel policy' })
    await expect(walletLink).toBeVisible({ timeout: 240_000 })
    const href = (await walletLink.getAttribute('href')) ?? ''
    const wallet = /\/contract\/(C[A-Z2-7]{55})$/.exec(href)?.[1]
    expect(wallet).toBeDefined()
    console.log(`[passkey] wallet ${wallet}`)

    // The policy is installed on the default rule, read straight from the policy contract.
    const params = (await view(POLICY, 'params', [addr(wallet as string), xdr.ScVal.scvU32(0)])) as {
      use_registry: boolean
      suffix_rule: boolean
    } | null
    expect(params?.use_registry).toBe(true)
    expect(params?.suffix_rule).toBe(true)

    // Listed poisoner: rejected by the contract, nothing lands on chain.
    const poisonerRadio = section.getByRole('radio', { name: 'A listed poisoner' })
    await expect(poisonerRadio).toBeEnabled({ timeout: 60_000 })
    const poisoner = ((await section.locator('label', { hasText: 'A listed poisoner' }).locator('[translate="no"]').textContent()) ?? '').trim()
    expect(await isListed(poisoner)).toBe(true)
    await poisonerRadio.check()
    await section.getByRole('button', { name: 'Pay with passkey' }).click()
    const blocked = section.getByRole('alert').filter({ hasText: 'Refused by the Doppel policy' })
    await expect(blocked).toBeVisible({ timeout: 120_000 })
    await expect(blocked).toContainText('KnownPoisoner')
    await expect(blocked).toContainText('3903')
    await expect(section.getByText('The contract allowed it.')).toHaveCount(0)

    // Safe recipient: confirmed on chain.
    const safeRadio = section.getByRole('radio', { name: 'A safe account' })
    await safeRadio.check()
    expect(await isListed(testnet.roles.admin)).toBe(false)
    await section.getByRole('button', { name: 'Pay with passkey' }).click()
    const done = section.getByRole('status').filter({ hasText: 'The contract allowed it.' })
    await expect(done).toBeVisible({ timeout: 180_000 })
    const txHref = (await done.locator('a').getAttribute('href')) ?? ''
    const hash = /\/tx\/([0-9a-f]{64})$/.exec(txHref)?.[1]
    expect(hash).toBeDefined()
    console.log(`[passkey] safe payment tx ${hash}`)

    const tx = await new rpc.Server(RPC_URL).getTransaction(hash as string)
    expect(tx.status).toBe(rpc.Api.GetTransactionStatus.SUCCESS)

    // Opt in: land the refusal as a FAILED tx so it can be verified on chain. `dry` stops before submitting.
    const proof = process.env.E2E_PASSKEY_PROOF
    if (proof) {
      const sign = (entry: string, expiration: number) =>
        page.evaluate(
          async ([e, x]) => {
            const path = '/src/lib/passkey.client.ts'
            const m = (await import(/* @vite-ignore */ path)) as {
              getKit: () => {
                connectWallet: () => Promise<unknown>
                signAuthEntry: (entry: string, o: { contextRuleIds: Array<number>; expiration: number }) => Promise<string>
              }
            }
            const kit = m.getKit()
            await kit.connectWallet()
            return kit.signAuthEntry(e as string, { contextRuleIds: [0], expiration: x as number })
          },
          [entry, expiration],
        )
      const res = await landPolicyRefusal({ wallet: wallet as string, poisoner, sibling: testnet.roles.admin, sign, submit: proof === '1' })
      console.log(`[passkey] proof ${JSON.stringify(res)}`)
      if ('dryRun' in res) expect(res.wouldFail).toBe(true)
      else {
        expect(res.status).toBe('FAILED')
        expect(res.contractCodes).toContain(3903)
      }
    }
  })
})
