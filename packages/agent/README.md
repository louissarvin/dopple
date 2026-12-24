<div align="center">

<img src="../../web/public/brand/doppel-mark.svg" alt="Doppel" width="96" height="96" />

# @doppel/agent

**Address-poisoning guards for agent payments on Stellar: an x402 hook and an MPP wrapper.**

Address-poisoning guards for agent payment protocols on Stellar. Each one checks the recipient with the same core as `withDoppel` (`@doppel/swk/core`): the payer's Horizon payment history (or your own `history`, or a Doppel backend via `api`) plus the on-chain threat registry's `is_listed`. They fail closed: BLOCK, a WARN that `onWarn` does not confirm, or a lookup that fails (without `failOpen`) stops the payment before anything is signed.

![x402](https://img.shields.io/badge/x402-2.35.0-111111)
![mpp](https://img.shields.io/badge/%40stellar%2Fmpp-0.7.1-111111)
![tests](https://img.shields.io/badge/bun%20test-13%20pass%2C%202%20skip-111111)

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

## Options

`payer` is required: it is the account whose history a lookalike imitates. Everything else is optional: `history`, `api`, `registry` (`{ contractId, rpcUrl }` or `false`; testnet has a default, mainnet has none yet), `onWarn`, `failOpen`, and `rpcUrl` (MPP channel reads). Import from `@doppel/agent/x402` or `@doppel/agent/mpp` to pull in only that protocol's peer dependency.

## Caveats

- Published `@stellar/mpp` 0.7.1 needs `@stellar/stellar-sdk` ^15.1.0 (it calls XDR methods that SDK 17 removed) and mppx ^0.6.29. Its unreleased `main` already moved to SDK 17. This package gives it SDK 15.1.0, while the Doppel checks stay on SDK 17 inside `@doppel/swk/core`.
- x402 ships with spend controls that only allow default assets (USDC). The tests price in testnet XLM, so they allow it explicitly.

## Key files

| What | Where |
|---|---|
| `doppelX402` (`onBeforePaymentCreation`) | [x402.ts#L39](src/x402.ts#L39) |
| `doppelMpp` and `mppRecipientCheck` | [mpp.ts#L51](src/mpp.ts#L51), [mpp.ts#L36](src/mpp.ts#L36) |

## Tests

```
$ bun run --filter @doppel/agent test      # captured 2026-12-24
@doppel/agent test:  13 pass
@doppel/agent test:  2 skip
@doppel/agent test:  0 fail
@doppel/agent test: Ran 15 tests across 2 files. [15.94s]
```

The 2 skips are the `DOPPEL_LIVE=1` tests.


`bun test` runs offline: real x402 client and Fastify seller (settled by an in-process `x402Facilitator`), real mppx client and server with `@stellar/mpp` methods, and recorded testnet `is_listed` answers. It covers lookalike, listed, declined-WARN and registry-down recipients, each aborting with 0 signer calls, plus a GO that reaches the scheme. The MPP channel recipient comes from an RPC stand-in, since no public testnet channel exists to read.

`DOPPEL_LIVE=1 bun test` uses friendbot-funded accounts. A normal payTo gets paid through the x402 flow, and a normal MPP charge gets paid (both HTTP 200 with a settlement header or receipt). A lookalike aborts with 0 signer calls on each.

Demo proof 4 (`scripts/demo/src/x402.ts`) uses this `doppelX402`: the hook refused a STRONG lookalike `payTo` before signing, and the same agent key's direct transfer to it then failed on chain with `#3902` (testnet tx [`f06d5964...`](https://stellar.expert/explorer/testnet/tx/f06d59645eca6695eb3c3b11c43c06f6454b99d585be7ebc7f4b0473f12634b8)). See [`../../proofs`](../../proofs/README.md).