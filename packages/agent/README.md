<div align="center">

<img src="../../web/public/brand/doppel-mark.svg" alt="Doppel" width="96" height="96" />

# @doppel/agent

**Address-poisoning guards for agent payments on Stellar: an x402 hook and an MPP wrapper.**

Address-poisoning guards for agent payment protocols on Stellar. Each one checks the recipient with the same core as `withDoppel` (`@doppel/swk/core`): the payer's Horizon payment history (or your own `history`, or a Doppel backend via `api`) plus the on-chain threat registry's `is_listed`. They fail closed: BLOCK, a WARN that `onWarn` does not confirm, or a lookup that fails (without `failOpen`) stops the payment before anything is signed.

![x402](https://img.shields.io/badge/x402-2.35.0-111111)
![mpp](https://img.shields.io/badge/%40stellar%2Fmpp-0.7.1-111111)
![tests](https://img.shields.io/badge/bun%20test-23%20pass%2C%202%20skip-111111)

</div>

## x402: `doppelX402`

An `onBeforePaymentCreation` hook for the x402 2.35 client. It checks `selectedRequirements.payTo` on `stellar:testnet` and `stellar:pubnet` and returns `{ abort: true, reason }`, so the client throws `Payment creation aborted: doppel DOPPEL_BLOCKED: ...` before the scheme builds or signs the auth entry. Requirements on other networks are left to other hooks.

```ts
import { x402Client, wrapFetchWithPayment } from '@x402/fetch';
import { ExactStellarScheme } from '@x402/stellar/exact/client';
import { doppelX402 } from '@doppel/agent/x402';

const client = new x402Client()
  .register('stellar:*', new ExactStellarScheme(signer))
  .onBeforePaymentCreation(doppelX402({ payer: signer.address, onDecision: (d) => log(d) }));
const pay = wrapFetchWithPayment(fetch, client);
```

`onDecision` receives `{ payTo, network, assessment, error }` for every Stellar payment, so the full verdict and the typed `DoppelError` are available even though x402 only carries the reason string.

## MPP: `doppelMpp` and `mppRecipientCheck`

`doppelMpp(method, opts)` wraps a `@stellar/mpp` client method.
- **Charge:** checks the server-chosen `recipient` before the SAC transfer auth is built or signed.
- **Channel:** reads the channel contract's `to()` once (a free simulation, cached per channel) and checks it before any commitment is signed.
- Other intents are refused.

It throws `DoppelBlockedError`, `DoppelWarningDeclinedError` or `DoppelCheckError`, and mppx rejects the fetch.

```ts
import { Mppx } from 'mppx/client';
import { stellar } from '@stellar/mpp/charge/client';
import { doppelMpp } from '@doppel/agent/mpp';

const mppx = Mppx.create({ methods: [doppelMpp(stellar.charge({ keypair }), { payer: keypair.publicKey() })] });
```

A channel's recipient is fixed when the contract is deployed, which happens outside the SDK. Check it first with `await mppRecipientCheck({ payer })(recipient, 'stellar:testnet')`.

## Merchant allowlist and per-payment cap

Both guards take two optional limits. They run first, with no network call, and fail closed even with `failOpen`. An approved merchant still goes through the Doppel check, so a listed or lookalike address on your list is still blocked.

```ts
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'; // testnet native SAC
const limits = {
  merchants: ['GDV35RWJWU3X364BC7G3G2YASATEJU7RMQVA7QNTUH7D5TKCFC26HFCV'],
  cap: { asset: XLM, max: 10_000_000n }, // 1 XLM per payment, in base units
};
client.onBeforePaymentCreation(doppelX402({ payer: signer.address, ...limits }));
doppelMpp(stellar.charge({ keypair }), { payer: keypair.publicKey(), ...limits });
```

| Option | Checks | Refusal |
|---|---|---|
| `merchants` | the recipient (x402 `payTo`, MPP charge `recipient`, channel `to()`) is in the list, exact strkey match | `DOPPEL_MERCHANT_NOT_APPROVED` |
| `cap: { asset, max }` | the payment is in `asset` (x402 `asset`, charge `currency`, channel `token()`) and its base-unit amount is at most `max` | `DOPPEL_OVER_CAP` |

x402 aborts with `Payment creation aborted: doppel DOPPEL_MERCHANT_NOT_APPROVED: ...`, and `onDecision` gets the typed error. MPP throws `DoppelLimitError` (a `DoppelError` with `code` and `recipient`). Bad limits (an invalid address, a non-C asset, a `max` that is not a positive bigint) throw `TypeError` when the guard is built. With `cap`, an MPP channel also reads `token()` once per channel. x402's own `spendControls` cap per asset too; `cap` gives MPP the same check and one config for both.

These limits live in the agent process. For limits a compromised agent cannot skip, put the agent key on a smart-account rule with the OZ spending-limit policy, Doppel, and the on-chain merchant allowlist [`doppel-allowlist`](../../contracts/doppel-allowlist/src/lib.rs) (an unapproved payment fails `#3930`, [`498ff251...`](https://stellar.expert/explorer/testnet/tx/498ff2518334165b2a2aa19f1aadbaeb8900b6e08c4c7ac6059cc5c90d4ee472)). `merchants` then acts as an early fail before signing. [`scripts/demo/src/agent-wallet`](../../scripts/demo/src/agent-wallet/README.md) does that on testnet, with an over-budget payment failing `#3221` ([`fdf39b8f...`](https://stellar.expert/explorer/testnet/tx/fdf39b8f6ae07312581c2b01aa0d98ccd9dec26b973e61e75620c3f1a6916cec)) and a listed-poisoner payment failing `#3903` ([`051d1b4c...`](https://stellar.expert/explorer/testnet/tx/051d1b4c0cbe7bf65a3f364839de2980d6e0206986bb608c5fa76f693ab72d15)).

## Options

`payer` is required: it is the account whose history a lookalike imitates. Everything else is optional: `merchants`, `cap`, `history`, `api`, `registry` (`{ contractId, rpcUrl }` or `false`; testnet has a default, mainnet has none yet), `onWarn`, `failOpen`, and `rpcUrl` (MPP channel reads). Import from `@doppel/agent/x402` or `@doppel/agent/mpp` to pull in only that protocol's peer dependency.

## Caveats

- Published `@stellar/mpp` 0.7.1 needs `@stellar/stellar-sdk` ^15.1.0 (it calls XDR methods that SDK 17 removed) and mppx ^0.6.29. Its unreleased `main` already moved to SDK 17. This package gives it SDK 15.1.0, while the Doppel checks stay on SDK 17 inside `@doppel/swk/core`.
- x402 ships with spend controls that only allow default assets (USDC). The tests price in testnet XLM, so they allow it explicitly.

## Key files

| What | Where |
|---|---|
| `doppelX402` (`onBeforePaymentCreation`) | [x402.ts#L43](src/x402.ts#L43) |
| `doppelMpp` and `mppRecipientCheck` | [mpp.ts#L58](src/mpp.ts#L58), [mpp.ts#L41](src/mpp.ts#L41) |
| `merchants` / `cap` checker and `DoppelLimitError` | [limits.ts#L33](src/limits.ts#L33), [limits.ts#L15](src/limits.ts#L15) |

## Tests

```
$ bun run --filter @doppel/agent test      # captured 2026-12-24
@doppel/agent test:  23 pass
@doppel/agent test:  2 skip
@doppel/agent test:  0 fail
@doppel/agent test: Ran 25 tests across 2 files. [7.24s]
```

The 2 skips are the `DOPPEL_LIVE=1` tests.


`bun test` runs offline: real x402 client and Fastify seller (settled by an in-process `x402Facilitator`), real mppx client and server with `@stellar/mpp` methods, and recorded testnet `is_listed` answers. It covers lookalike, listed, declined-WARN and registry-down recipients, each aborting with 0 signer calls, plus a GO that reaches the scheme. The limit tests cover a recipient off the merchant list (no registry lookup), an approved but listed merchant (still blocked), an amount over the cap, a payment in another asset, a channel whose `token()` is not the capped asset, `failOpen` not lifting limits, and bad options. The MPP channel recipient comes from an RPC stand-in, since no public testnet channel exists to read.

`DOPPEL_LIVE=1 bun test` uses friendbot-funded accounts. A normal payTo gets paid through the x402 flow, and a normal MPP charge gets paid (both HTTP 200 with a settlement header or receipt). A lookalike aborts with 0 signer calls on each.

Demo proof 4 (`scripts/demo/src/x402.ts`) uses this `doppelX402`: the hook refused a STRONG lookalike `payTo` before signing, and the same agent key's direct transfer to it then failed on chain with `#3902` (testnet tx [`f06d5964...`](https://stellar.expert/explorer/testnet/tx/f06d59645eca6695eb3c3b11c43c06f6454b99d585be7ebc7f4b0473f12634b8)). See [`../../proofs`](../../proofs/README.md).