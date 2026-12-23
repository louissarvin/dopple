/// <reference types="node" />
// Node-level integration of the /protect wallet path: the real wallet.client.ts sendPayment, the real
// Stellar Wallets Kit with its Hana module and withDoppel, real Horizon history, the real testnet registry
// and a real submit. The only stand-in is Hana's extension transport, which signs with a friendbot key.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk'
import { api, isListed, testnet } from './real'
import type * as WalletLib from '../src/lib/wallet.client'

const user = Keypair.random()
const signed = { count: 0 }
;(globalThis as { window?: unknown }).window = {
  fetch: globalThis.fetch,
  location: { origin: 'http://localhost' },
  addEventListener() {},
  removeEventListener() {},
  postMessage() {},
  hanaWallet: {
    stellar: {
      getPublicKey: () => Promise.resolve(user.publicKey()),
      signTransaction: ({ xdr, networkPassphrase }: { xdr: string; networkPassphrase: string }) => {
        signed.count++
        const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase)
        tx.sign(user)
        return Promise.resolve(tx.toXDR())
      },
      signMessage: () => Promise.reject(new Error('unused')),
      signAuthEntry: ({ xdr }: { xdr: string }) => Promise.resolve(xdr),
    },
  },
}
// The MetaMask module probes a bare `location` while restoring a session.
;(globalThis as { location?: unknown }).location ??= { origin: 'http://localhost', href: 'http://localhost/' }
afterAll(() => {
  delete (globalThis as { window?: unknown }).window
})

type Wallet = typeof WalletLib
let wallet: Wallet
let poisoner: string

beforeAll(async () => {
  expect(await (await import('../src/lib/wallet.client')).fundWithFriendbot(user.publicKey())).toBe(true)
  wallet = await import('../src/lib/wallet.client')
  const { StellarWalletsKit } = await import('@creit.tech/stellar-wallets-kit')
  // sendPayment runs the module's own init() before validating input; then pick the Hana module.
  const res = await wallet.sendPayment(user.publicKey(), { recipient: 'x', amountXlm: '1' })
  expect(res.status).toBe('error')
  StellarWalletsKit.setWallet('hana')

  const feed = await api<{ items: Array<{ address: string }> }>('/v1/poisoners?limit=20')
  for (const p of feed.items) {
    if (await isListed(p.address)) {
      poisoner = p.address
      break
    }
  }
  expect(poisoner).toBeDefined()
  console.log(`[wallet] sender ${user.publicKey()} poisoner ${poisoner}`)
})

describe('wallet guard on testnet', () => {
  test('listed poisoner is blocked before the wallet signs', async () => {
    const before = signed.count
    const res = await wallet.sendPayment(user.publicKey(), { recipient: poisoner, amountXlm: '1' })
    expect(res.status).toBe('blocked')
    if (res.status !== 'blocked') return
    expect(res.finding.recipient).toBe(poisoner)
    expect(res.finding.reasons.some((r) => r.severity === 'BLOCK')).toBe(true)
    expect(signed.count).toBe(before)
  })

  test('safe recipient is signed and lands on testnet', async () => {
    const before = signed.count
    const res = await wallet.sendPayment(user.publicKey(), {
      recipient: testnet.roles.admin,
      amountXlm: '1',
      memo: 'doppel e2e',
    })
    expect(res.status).toBe('submitted')
    if (res.status !== 'submitted') return
    expect(res.verdict).toBe('GO')
    expect(signed.count).toBe(before + 1)
    const hz = (await (await fetch(`https://horizon-testnet.stellar.org/transactions/${res.hash}`)).json()) as { successful: boolean; source_account: string }
    expect(hz.successful).toBe(true)
    expect(hz.source_account).toBe(user.publicKey())
    console.log(`[wallet] submitted ${res.hash} ${res.explorer}`)
  })
})
