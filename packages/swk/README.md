<div align="center">

<img src="../../web/public/brand/doppel-mark.svg" alt="Doppel" width="96" height="96" />

# @doppel/swk

**Address-poisoning guard for Stellar Wallets Kit. Wrap any kit module and every recipient is checked before the wallet is asked to sign.**

It decodes the transaction, checks each destination against the sender's own history and the on-chain Doppel registry, and throws before the wallet ever sees a lookalike. This is the guard for classic `G` wallets such as Varial (formerly Freighter), xBull, Albedo and Hana, which the on-chain policy cannot reach. The web app's /protect page uses it.

![swk](https://img.shields.io/badge/Stellar%20Wallets%20Kit-2.8.0-111111)
![sdk](https://img.shields.io/badge/stellar--sdk-17.5.0-111111)
![tests](https://img.shields.io/badge/bun%20test-40%20pass%2C%201%20skip-111111)

</div>

```ts
import { StellarWalletsKit } from '@creit.tech/stellar-wallets-kit';
import { defaultModules } from '@creit.tech/stellar-wallets-kit/modules/utils';
import { withDoppel } from '@doppel/swk';

StellarWalletsKit.init({ modules: defaultModules().map(m => withDoppel(m)) });
```

Tested against `@creit.tech/stellar-wallets-kit` 2.8.0 (the current npm release) and `@stellar/stellar-sdk` 17.5.0. stellarwalletskit.dev now documents a 3.0 beta; this package stays on 2.x because Smart Account Kit 0.11's adapter accepts only `>=2.6.0 <3.0.0`.

## What it checks

`signTransaction` and `signAndSubmitTransaction` decode the envelope (the inner transaction of a fee bump too) and collect each destination:

- `payment`, `pathPaymentStrictSend`, `pathPaymentStrictReceive`, `createAccount`, `accountMerge`
- contract calls `transfer` (to is arg 1), `transfer_from` (arg 2) and `approve` (spender is arg 1), from the host function and from every auth tree, so a router that moves the user's tokens is covered
- muxed M addresses are resolved to their base account before matching

Each recipient is looked up in the on-chain Doppel threat registry (a free `is_listed` simulation, cached per wrapped module) and runs through the `@doppel/check` verdict table against the sender's own history. A listed recipient is BLOCK even if the user paid it before, since that earlier payment may have been the loss itself.

| Verdict | What happens |
|:-|:-|
| BLOCK | throws `DoppelBlockedError`; the wallet is never called |
| WARN | awaits `onWarn(finding)`; only `true` continues, anything else throws `DoppelWarningDeclinedError` |
| GO | the inner module signs as usual |

`signMessage`, `signAuthEntry`, `getAddress` and everything else go straight to the inner module.

## Options

```ts
withDoppel(module, {
  history: async (sender) => myIndexer.counterparties(sender), // or
  api: 'https://your-doppel-backend',                          // POST /v1/check, adds feed and dust signals
  onWarn: (w) => confirm(`${w.recipient} looks like ${w.matched}. Send anyway?`),
  registry: { contractId: 'C...', rpcUrl: 'https://...' },  // or false
  failOpen: false,
});
```

- No `history` and no `api`: history comes from Horizon `/accounts/{id}/payments` (SDF public or testnet Horizon, picked from the kit's network). It reads the newest 600 payments. Everyone the user paid counts, and so does anyone who paid the user more than 0.01. Dust never counts, because poisoners dust their targets. Use `horizonHistory({ url, maxPages, dustMax })` to point it elsewhere.
- Without `onWarn`, a WARN declines.
- `registry`: on testnet it defaults to the deployed registry (`TESTNET_REGISTRY` from `@doppel/check/errors`) through `soroban-testnet.stellar.org`. There is no mainnet registry yet, so on mainnet nothing is checked until you pass `contractId` and `rpcUrl`. `false` turns it off.
- `failOpen` (default false): when the XDR cannot be decoded, or Horizon, the API or the registry RPC fails, signing is refused with `DoppelCheckError`. Set it to true to sign anyway. Failed lookups are never cached.

## Errors

```ts
try {
  await StellarWalletsKit.signTransaction(xdr, { address });
} catch (e) {
  if (e instanceof DoppelBlockedError) {
    e.code;      // 'DOPPEL_BLOCKED'
    e.recipient; // the lookalike the transaction pays
    e.matched;   // the past counterparty it imitates
    e.variant;   // LOOKALIKE, SUFFIX_LOOKALIKE, MUXED_LOOKALIKE, KNOWN_POISONER, ...
  }
}
```

When the wallet itself fails with a Doppel contract code, for example a sign-and-submit wallet whose transaction hits the on-chain policy, the error is rethrown as `DoppelContractError` with `contractCode` (policy 3901 to 3919, or registry 1 to 10), `contractErrorName` and a readable `message`. Other wallet errors pass through unchanged. The decoder is `decodeDoppelError` from `@doppel/check/errors`. It runs smart-account-kit 0.11.1's decoder first, whose registry stops at 3227, then Doppel's codes. It reads simulation error strings and responses, getTransaction results with diagnostic events, and `Error(Contract, #N)` values.

## Without the wallet kit

`@doppel/swk/core` exports the same checks without Stellar Wallets Kit or smart-account-kit: `createAssessor` (per-recipient results), `createGuard` (an envelope), `createRecipientGuard` (recipients known before any transaction), `decodeTransfers`, `horizonHistory`, `registryLookup` and `simulateView`. The `stellar-doppel` CLI and `@doppel/agent` use it.

## Caveats

- The kit docs neither show nor forbid wrapping a module. The wrapper is a Proxy, so optional members (`signAndSubmitTransaction`, `isPlatformWrapper`, `onChange`, `disconnect`, hardware `getAddresses`) exist on the wrapper exactly when they exist on the module.
- Kit errors use a numeric `IKitError.code`; Doppel errors use string codes, which `parseError` passes through unchanged.
- Kit 3.0.0-beta.1 moves `ModuleInterface` to `@stellar-wallets-kit/core` and adds optional `attach(context)` and `detach()`. The Proxy forwards those as well, but only 2.8.0 is tested.
- A contract (C) sender has no Horizon payments history, so the default source returns nothing for it. Pass `history` or `api` for smart wallets.
- Any contract's `transfer` is checked, not only SACs. That is deliberate: SEP-41 tokens share the signature.

## Key files

| What | Where |
|---|---|
| `withDoppel` Proxy around a kit module | [guard.ts#L12](src/guard.ts#L12) |
| Envelope decode: classic ops, contract calls, auth trees, fee bumps | [transfers.ts#L40](src/transfers.ts#L40) |
| Assessment and enforcement | [assess.ts#L100](src/assess.ts#L100), [assess.ts#L146](src/assess.ts#L146), [assess.ts#L156](src/assess.ts#L156) |
| Horizon history source (dust never counts) | [sources.ts#L108](src/sources.ts#L108) |
| Registry `is_listed` by free simulation | [registry.ts#L23](src/registry.ts#L23), [registry.ts#L67](src/registry.ts#L67) |
| Typed errors | [errors.ts#L49](src/errors.ts#L49), [errors.ts#L73](src/errors.ts#L73) |

## Tests

```
$ bun run --filter @doppel/swk test      # captured 2026-12-24
@doppel/swk test:  40 pass
@doppel/swk test:  1 skip
@doppel/swk test:  0 fail
@doppel/swk test: Ran 41 tests across 1 file. [8.92s]
```

Offline, against the real kit 2.8.0 modules with an RPC stand-in and recorded testnet `is_listed` answers (`test/registry-sim.json`). The skipped test is the live one.

## Claims and how to check them

| Claim | Check | Result |
|---|---|---|
| A listed poisoner is refused before any signer call, and a safe payment is signed and lands on testnet | `cd web && bun run test:wallet` (real `sendPayment` from `web/src/lib/wallet.client.ts`, the kit's Hana module wrapped by `withDoppel`, a friendbot-funded key) | 2 of 2 on 2026-12-24 per the team's final E2E run; latest GO payment tx [`65261ebc...`](https://stellar.expert/explorer/testnet/tx/65261ebc77238c5172f6a4172eec41233c22a79c14361816f76c4d7e3a55e642). Not rerun for this README, because it spends testnet XLM |
| The unit suite passes | `bun test` | 40 pass, 1 skip |
