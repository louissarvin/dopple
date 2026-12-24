<div align="center">

<img src="../web/public/brand/doppel-mark.svg" alt="Doppel" width="96" height="96" />

# Doppel proofs

**Every refusal the policy makes, landed as a real FAILED transaction on Stellar testnet, and re-checkable without keys.**

[`testnet.json`](testnet.json) records one full run of [`scripts/demo`](../scripts/demo/README.md): 17 setup transactions and 37 proof transactions across 10 proofs, each with the status and `#39xx` error code it was expected to produce and the one it did produce. `bun run verify` fetches every transaction from testnet RPC and compares again.

![network](https://img.shields.io/badge/network-testnet-111111)
![proofs](https://img.shields.io/badge/proofs-10-111111)
![txs](https://img.shields.io/badge/verify-37%20txs%2C%200%20mismatches-111111)

</div>

## Check it yourself

```
$ bun run verify            # from the repo root; reads testnet only, needs no keys
...
@doppel/demo verify: {"t":"2026-12-24T08:18:42.169Z","event":"verify.done","txs":37,"mismatches":[],"fallbacks":[]}
@doppel/demo verify: Exited with code 0
```

Captured on 2026-12-24. Besides the 37 transactions, the same run checked the `configured`, `upgrade_proposed` and `upgraded` events of proof 5, the registry entry TTL of proofs 1 and 6, and the wasm hash and TTL of all 10 contracts the proofs use (policy, registry, OZ threshold, OZ Ed25519 verifier and wallets A to F). The wallets and demo contracts live until about ledger 6,933,769, roughly 30 days after 2026-12-24.

## The run

Generated 2026-12-23 08:27 UTC with Stellar CLI 30.1.0, `@stellar/stellar-sdk` 17.5.0, bun 1.4.4 and x402 2.35.0. It took 437 s and paid 12.1258832 XLM in fees from friendbot funds.

The demo deploys its own registry (`CALS3IBC...RLZN`) and policy (`CC2IPFKZ...HUIF`) with the minimum 10-ledger delay, so the timelocked upgrade in proof 5 fits in one run. They run the same wasm as the canonical deployment (`efd895ee...` and `ac17fb93...`), which uses a 17,280-ledger delay. Every wallet is a real OZ v0.8.0 smart account (wasm `c514d35e...`) with rule 0 = [OZ simple threshold(1), Doppel].

| # | What it proves | Result on chain | Transactions |
|---|---|---|---|
| 1 | The first payment teaches the policy the real address | SUCCESS | [`eadfe3d5`](https://stellar.expert/explorer/testnet/tx/eadfe3d5d03c6fd156a69b7e6c795a5427b271d01b07227bdfb91fd9eb667eea) |
| 2 | A suffix-only lookalike (last 4 equal, first 4 different) is refused | FAILED `#3907` | [`f75c7ce8`](https://stellar.expert/explorer/testnet/tx/f75c7ce8c75b86b5ed9aa0e91ba8b459917b9ad731ec94cfe1c4dc3cf8571a19) |
| 3 | A registry-listed address is refused with no history at all (replay of a 2026-05-11 mainnet loss lookalike) | report SUCCESS, pay FAILED `#3903` | [`1d5ac984`](https://stellar.expert/explorer/testnet/tx/1d5ac9843d3124bef7c6c19a04f5f340a55fbc92c38f5a6311c4aa033e0f7bdb), [`0754eea3`](https://stellar.expert/explorer/testnet/tx/0754eea3bc83cb8f4d286bebe0dc061d89ab89bde89fd2585c51f7d0bc0c01ef) |
| 4 | Agent path: the x402 hook aborts a lookalike `payTo` before signing (no tx), and the agent key's direct transfer to the 4+4 lookalike fails | FAILED `#3902` | [`2bc1c3da`](https://stellar.expert/explorer/testnet/tx/2bc1c3da8aef8f39c036a680f7b6637fd8dfc9603fefb7069404cab650043c04), [`4e07277f`](https://stellar.expert/explorer/testnet/tx/4e07277f7c7e23550fd1c5059f4a08f96f4df7dc7073a14c347cacebdfa1ed48), [`f06d5964`](https://stellar.expert/explorer/testnet/tx/f06d59645eca6695eb3c3b11c43c06f6454b99d585be7ebc7f4b0473f12634b8) |
| 5 | One timelocked upgrade patches every installed wallet: v1 lets a muxed lookalike through on wallets A, B and C; after `propose_upgrade`, the delay, and `execute_upgrade`, the same payment fails on all three while the real muxed address still passes | FAILED `#3904` x3 | upgrade [`d9b86ea5`](https://stellar.expert/explorer/testnet/tx/d9b86ea57dff0a772975a25f1eb2a4a4742a03b5a642accfc206e7e4eea730a6), [`88f00bc0`](https://stellar.expert/explorer/testnet/tx/88f00bc00fa477d4324bc455970d23c2e05a047e974d7a64ff684beb0f53eab3); blocked [`c3e69bc7`](https://stellar.expert/explorer/testnet/tx/c3e69bc76972ed266dfe69c023c9dd9703a07b4b0fdd69707a601031087c1eea), [`9727352e`](https://stellar.expert/explorer/testnet/tx/9727352ea3315d0169e359640dade573ba6507b7c44a969db1805057470df333), [`bada4776`](https://stellar.expert/explorer/testnet/tx/bada4776d2fa390c372c08e5b8cf882f7ba3039535525fa6ff64c3760c29d110) (15 txs in all) |
| 6 | A registry listing's TTL is its threat lifetime | `liveUntilLedgerSeq` 6,933,774 = `expires` | [`1d5ac984`](https://stellar.expert/explorer/testnet/tx/1d5ac9843d3124bef7c6c19a04f5f340a55fbc92c38f5a6311c4aa033e0f7bdb) |
| 7 | The owner can always leave: blocked payment, then `remove_policy` signed by the rule signer alone, then the same payment passes | FAILED `#3907`, SUCCESS, SUCCESS | [`a8052020`](https://stellar.expert/explorer/testnet/tx/a8052020d5b7baf4f02480d5c6a78c590f21eb362fd94961b83d47c4042f59d0), [`0c0415dd`](https://stellar.expert/explorer/testnet/tx/0c0415ddf0b53b0b3fef6aefc0ddc6c0fccc329880437eafa1b9d9477bb60c97), [`af280bff`](https://stellar.expert/explorer/testnet/tx/af280bff311731ca8688be8206499d54063d6665af32925d263bfcf2fc70ca6c) |
| 8 | Strict mode refuses a call Doppel cannot decode; the same call passes on a non-strict wallet | SUCCESS, FAILED `#3913` | [`98ab6258`](https://stellar.expert/explorer/testnet/tx/98ab62582ff43f874d70b83545de2f7d4bb75deb6480cb34c02de14c549d0404), [`40da85b9`](https://stellar.expert/explorer/testnet/tx/40da85b991e6ccd3e3e0483ba424f027eec93a1c73475b4c7bcb2c6bbed90911) |
| 9 | The threshold policy cannot be removed from a rule Doppel guards, on the same rule or across rules | FAILED `#3910` x2 | [`ada3135a`](https://stellar.expert/explorer/testnet/tx/ada3135aeb66df660a8bfebdd94081bedddd8b19dcb2a7d6449f3d8d4d4913ee), [`1e852ddf`](https://stellar.expert/explorer/testnet/tx/1e852ddf329867efdaf1aeb95037f0f44d0cab8812465a2f4576a9850dcceeea) |
| 10 | Losing one key of a 1-of-2 wallet never freezes it; with the `require_all_signers` opt-in a single key cannot pay, yet can still remove the lost key and then pay | SUCCESS x2; FAILED `#3901`, then SUCCESS x2 | [`366aabaa`](https://stellar.expert/explorer/testnet/tx/366aabaad8de0443bde1fa18ac70fb620ad271ede4463736dbb4f3593c5fcdd4), [`e7150091`](https://stellar.expert/explorer/testnet/tx/e71500916d9847633db20bac654f2d5850c0faf0b7c6d4bf9b0389d01017a3bd), [`9b691e81`](https://stellar.expert/explorer/testnet/tx/9b691e81791feb892bf030142fb7c24d8bb8a19e18e20a28fda75169641b01fe), [`5700cd2e`](https://stellar.expert/explorer/testnet/tx/5700cd2e1d419066c3639852e69af283490080286698aa852c2fb64d2853096d), [`138c0cc3`](https://stellar.expert/explorer/testnet/tx/138c0cc38a0ac79752bf7e19adbee19756d2557203002a7b38a675631436b143) |

Every hash, label and expected outcome is in [`testnet.json`](testnet.json) under `proofs[].txs`.

## Passkey wallet proof (separate run)

Not part of `testnet.json` and not checked by `bun run verify`; it comes from the web app's passkey flow on the canonical policy `CCK74XVR...A5YF`. The in-app flow refuses before submitting; to prove the contract enforces it on chain, we submitted one anyway and it failed with KnownPoisoner.

| What | Result | Transaction |
|---|---|---|
| Passkey smart account pays a listed poisoner, submitted without a final simulation (`web/e2e/failed-proof.ts`, run once on 2026-12-24) | FAILED `#3903` KnownPoisoner, ledger 6,416,295 | [`d3851c25...`](https://stellar.expert/explorer/testnet/tx/d3851c2577b6feda7766b4fb587a1bac59f4791cce2ff34cc3d306dc5157feae) |
| The same wallet ([`CDP7I7CR...GGRX`](https://stellar.expert/explorer/testnet/contract/CDP7I7CRA2ZQX55VFQ3JYMFJW7JW6H4DWIZJ73U23SPGIAW2CPF5GGRX)) pays a safe account | SUCCESS | [`35ff7602...`](https://stellar.expert/explorer/testnet/tx/35ff7602b3e1027912f17bb6d5a645f237d19076ea6c182def59ae0e60aa078f) |

## How a refused payment lands on chain

Simulation of a payment the policy refuses fails, so a normal client never submits it, and OZ Channels refuses transactions whose auth fails. The demo pays its own fees and builds the failing transaction's footprint by hand: the record-mode footprint of the failing transfer, plus the `__check_auth` footprint from an enforce-mode simulation of a sibling payment the wallet can make, plus the keys the policy reads for the rejected destination ([`footprint.ts#L40`](../scripts/demo/src/footprint.ts#L40), [`wallet.ts#L213`](../scripts/demo/src/wallet.ts#L213)). The transaction lands, fails, and its diagnostic events carry `Error(Contract, #39xx)` from the policy, which the verifier decodes ([`diagnostics.ts#L46`](../scripts/demo/src/diagnostics.ts#L46)).

## Labeled shortcuts

- **The 4+4 pair is a birthday pair**: two fresh keys that share the first and last 4 characters, which costs about 2^16 keys. It is not the cost of matching a fixed target with 4+4 (about 2^32).
- **The suffix-only lookalike is real**: ground against a fixed `REAL` address.
- **The 10-ledger delay** is the contract minimum, used only by the demo deployment.
