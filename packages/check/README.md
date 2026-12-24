<div align="center">

<img src="../../web/public/brand/doppel-mark.svg" alt="Doppel" width="96" height="96" />

# @doppel/check

**The lookalike rule and verdict table, in TypeScript, with no network calls.**

Given a recipient, the sender's past counterparties and a few signals, `checkRecipient` returns GO, WARN or BLOCK with reasons. It is the same rule the on-chain policy runs ([`doppel-match`](../../contracts/README.md#crates)), checked against the same 59 live mainnet pairs in [`vectors.json`](vectors.json). Every other Doppel surface uses it: the backend, the wallet guard, the agent hooks, the CLI and the web app.

![tests](https://img.shields.io/badge/bun%20test-119%20pass-111111)
![sdk](https://img.shields.io/badge/stellar--sdk-17.5.0-111111)
![version](https://img.shields.io/badge/version-0.1.0-111111)

</div>

## The rule

```
pre(a, b) = shared leading strkey chars, suf(a, b) = shared trailing strkey chars
STRONG    = same kind, a != b, pre >= 4 and suf >= 4
SUFFIX    = same kind, a != b, suf >= 4
```

| Signal | Verdict | Reason code |
|---|---|---|
| Destination listed on the registry (or reportable in the backend) | BLOCK | `KNOWN_POISONER` |
| STRONG lookalike of a past counterparty | BLOCK | `LOOKALIKE` |
| SUFFIX lookalike plus a second signal (dusted the sender, listed, flagged in the directory, or the account does not exist) | BLOCK | `SUFFIX_LOOKALIKE` |
| SUFFIX lookalike alone | WARN | `SUFFIX_LOOKALIKE` |
| Muxed destination whose base differs from the counterparty it resembles | BLOCK if STRONG or a second signal, else WARN | `MUXED_LOOKALIKE` |
| Stellar Expert directory tags the destination as hostile | BLOCK | `DIRECTORY_FLAG` |
| Destination sent dust to the sender, or does not exist | WARN | `DUSTED_SENDER`, `DESTINATION_MISSING` |
| Dust from the destination copied the sender's memo | WARN | `MEMO_COPY` |
| Detected in the feed but not past the reporting gate | WARN | `DETECTED_UNCONFIRMED` |
| Sender transacted with this address before, and it is not listed or detected | GO | `KNOWN_COUNTERPARTY` |

Why both tiers: in the full census of six funder rings, 28 of 41 verified losses went to lookalikes that share only the last 4 characters. A first-4-and-last-4 rule catches 13 of 41. See [`../../evidence`](../../evidence/README.md).

```ts
import { checkRecipient, compareAddresses } from '@doppel/check';

compareAddresses(lookalike, real);                // { tier: 'STRONG', pre: 4, suf: 4, ... } or null
checkRecipient({ sender, destination, history }, { listed, dustedSender, destinationExists });
```

`@doppel/check/errors` decodes Doppel contract errors (policy 3901 to 3919, registry 1 to 10) from simulation strings, `getTransaction` results and `Error(Contract, #N)` values, after running smart-account-kit 0.11.1's own decoder.

## Key files

| What | Where |
|---|---|
| Verdict table | [check.ts#L77](src/check.ts#L77) |
| Matcher | [match.ts#L43](src/match.ts#L43), [match.ts#L69](src/match.ts#L69) |
| Strkey parsing (G, C, M, W with checksum) | [strkey.ts#L87](src/strkey.ts#L87) |
| Memo normalization for `MEMO_COPY` | [memo.ts#L28](src/memo.ts#L28) |
| Contract error decoder | [contract-errors.ts#L146](src/contract-errors.ts#L146) |
| Shared vectors (44 STRONG, 15 SUFFIX) | [vectors.json](vectors.json) |

## Test

```
$ bun run --filter @doppel/check test      # captured 2026-12-24
@doppel/check test:  119 pass
@doppel/check test:  0 fail
@doppel/check test: Ran 119 tests across 3 files. [2.28s]
```

`contract-errors.test.ts` decodes recorded testnet failures (`test/testnet-errors.json`) back to their names.

## Claims and how to check them

| Claim | Check | Result (2026-12-24) |
|---|---|---|
| Rust and TypeScript agree on every live pair | `bun test` here and `cargo test -p doppel-match` in `contracts/` | 119 pass; `all_census_pairs_classify_as_labeled` passes |
| The vectors are 59 mainnet pairs | `jq '.pairs \| length' vectors.json` | `59` |
