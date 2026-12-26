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

The demo deploys its own registry (`CALS3IBC...RLZN`) and policy (`CC2IPFKZ...HUIF`) with the minimum 10-ledger delay, so the timelocked upgrade in proof 5 fits in one run. They run the same wasm the canonical deployment ran when they were recorded (`efd895ee...` and `ac17fb93...`); the canonical pair uses a 17,280-ledger delay, and its policy has run 0.2.1 (`89072c7f...`, binver only) since 2026-12-26. Every wallet is a real OZ v0.8.0 smart account (wasm `c514d35e...`) with rule 0 = [OZ simple threshold(1), Doppel].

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

## Agent wallet proof (separate file, checked by `bun run verify`)

[`agent-wallet.json`](agent-wallet.json) records [`scripts/demo/src/agent-wallet`](../scripts/demo/src/agent-wallet/README.md): an OZ v0.8 smart account ([`CCEEL4Y4...KCGU`](https://stellar.expert/explorer/testnet/contract/CCEEL4Y4BMG3SMFIAESWYINZXTZYPMPA5GUQG5YROIWANC4RH24BKCGU)) whose agent key may only call the XLM SAC, under [threshold(1), Doppel `CCK74XVR...A5YF`, OZ spending limit `CC3CEYQA...YPA5` at 5 XLM per 17,280 ledgers]. Run 2026-12-24 15:09 UTC, 88 s, 0.198 XLM in fees. `bun run verify` checks these 5 transactions after the 37 above, plus the live rule and spending-limit state.

| # | What | Result | Transaction |
|---|---|---|---|
| a | Owner adds the agent rule; agent pays the approved merchant 3 XLM, then 1.5 XLM | SUCCESS x3 | [`0eef50ec`](https://stellar.expert/explorer/testnet/tx/0eef50ec12809b5965f78e9b71aaa76321a6c6ca557adfc9fcb6553dbb2a739f), [`31f6cf69`](https://stellar.expert/explorer/testnet/tx/31f6cf690771b2abce39d754c787b7cc20d9c5f4b06eadeb2b6060f4f17e60c0), [`41d052bb`](https://stellar.expert/explorer/testnet/tx/41d052bb269a24e61eee35273cb919836d2693c220a79da3249896973311aa50) |
| b | 1 XLM more to the same merchant, over the 5 XLM budget | FAILED `#3221` SpendingLimitExceeded (OZ spending limit) | [`fdf39b8f`](https://stellar.expert/explorer/testnet/tx/fdf39b8f6ae07312581c2b01aa0d98ccd9dec26b973e61e75620c3f1a6916cec) |
| c | 0.4 XLM to a registry-listed poisoner, within budget | FAILED `#3903` KnownPoisoner (Doppel) | [`051d1b4c`](https://stellar.expert/explorer/testnet/tx/051d1b4c0cbe7bf65a3f364839de2980d6e0206986bb608c5fa76f693ab72d15) |

Both refusals failed simulation first (recorded in the file) and were then submitted once without a final simulation, as described below.

## Agent allowlist proof (separate file, checked by `bun run verify`)

[`agent-allowlist.json`](agent-allowlist.json) records the on-chain merchant allowlist: [`contracts/doppel-allowlist`](../contracts/doppel-allowlist/src/lib.rs) deployed as [`CAKHK5I3...E7D3`](https://stellar.expert/explorer/testnet/contract/CAKHK5I3RBCZKSWZ2GVBGH2Y6KRGO2XDR5623XYIMWAR4BK2D3LDE7D3) (wasm `c6fe550e...4924`, upload [`ce918a9f`](https://stellar.expert/explorer/testnet/tx/ce918a9f5627cc8d6600301f4c14a752493037d10caa1b0940f5967d0b757a15), deploy [`63656603`](https://stellar.expert/explorer/testnet/tx/636566031200de67fadfa7b33051ef6d8de1d70ed304a7a7dcf2218a51ceec28)), on a fresh wallet [`CD5ZUBTS...DKG4`](https://stellar.expert/explorer/testnet/contract/CD5ZUBTSLXPWBB4BH6ANHHQID6H5YZX7ZEA2VVRVTGGT4227XSRUDKG4) whose agent rule holds [allowlist, threshold(1), Doppel, spending limit]. Run 2026-12-25 02:18 UTC, 68 s, 0.242 XLM in fees. `bun run verify` checks these 7 transactions after the 42 above, plus the live rule and approved list.

| # | What | Result | Transaction |
|---|---|---|---|
| d | Owner adds the agent rule with allowlist [merchant]; agent pays the merchant 1 XLM | SUCCESS x2 | [`8325fe25`](https://stellar.expert/explorer/testnet/tx/8325fe25759e0f9992ff2dcb05bb63ea3facd0c1543b7134e896ce672414f162), [`da109ec9`](https://stellar.expert/explorer/testnet/tx/da109ec92be92dc1e8c74ad3f583e387d4cbada09945800dffe3a4ccbd286875) |
| e | Agent pays a fresh, unlisted, non-lookalike account within budget | FAILED `#3930` RecipientNotApproved (allowlist) | [`498ff251`](https://stellar.expert/explorer/testnet/tx/498ff2518334165b2a2aa19f1aadbaeb8900b6e08c4c7ac6059cc5c90d4ee472) |
| f | Owner's rule 0 calls `add_recipient` for a newcomer; agent pays it 1 XLM (the agent's own `add_recipient` was refused at simulation with OZ `#3002`) | SUCCESS x2 | [`dfa71b76`](https://stellar.expert/explorer/testnet/tx/dfa71b767daded6dfb6bc510fb8fdcc7f785e29ff3312d2e48c088c951755de1), [`e2fb4c6d`](https://stellar.expert/explorer/testnet/tx/e2fb4c6d4f304cd5aae28aeeacb640b6f51d5276eddc554489444a68e0f6c4b8) |

Payment e failed simulation first (1 XLM, recorded) and was then submitted once at 0.05 XLM, below Doppel's learning floor, so its hand-built footprint needs no history writes.

## x402 paid check proof (separate file, checked by `bun run verify`)

[`x402-paid-api.json`](x402-paid-api.json) records one paid call to the backend's `POST /v1/paid/check` on testnet, 2026-12-25. Settlement tx [`00f19a1e`](https://stellar.expert/explorer/testnet/tx/00f19a1e940a5bb2bc7565f06422482b2d2eb0c17224b97435fda86d07543bbc) (ledger 6,431,398, successful): one SAC transfer of 0.01 XLM from a friendbot-funded payer to Doppel's revenue account `GCD3IGMZ...GCCE`, wrapped in a fee bump paid by an x402.org facilitator signer, so the payer paid no fee. Before signing, the payer's `doppelX402` hook checked Doppel's own `payTo` (GO, with that address as the only allowed merchant and a cap equal to the price). The paid answer for the README pair was BLOCK. `bun run verify` checks this transaction after the 49 above (`x402Paid.verify.done`): outcome, ledger, payer, payee, asset, amount, and that the payer was not the fee source. Recorded by `bun run --filter @doppel/demo x402-paid`, which spends friendbot funds and overwrites the file.

## Policy upgrade (separate file)

[`policy-upgrade.json`](policy-upgrade.json) records the canonical policy's upgrade from 0.2.0 to 0.2.1 through its own 17,280-ledger timelock, stage `executed`. Only `binver` changes; the new wasm `89072c7f...755ad0` records `bldimg`, `bldopt` and `source_repo`.

| Step | Transaction | Ledger |
|---|---|---|
| Upload wasm | [`c79f8a6d`](https://stellar.expert/explorer/testnet/tx/c79f8a6d1a8e57103b4cf5b28b288d6143c2bfcdc7b697bf6492319d28873812) | 6,431,813 |
| `propose_upgrade` (event `upgrade_proposed`, eta 6,449,096) | [`7304d2e7`](https://stellar.expert/explorer/testnet/tx/7304d2e786bf9e1d59f391aba0239f0a5d3f383826aaa149d831bfbf416e0d16) | 6,431,816 |
| Stellar Registry `unverified/doppel-policy@0.2.1` | [`c6403810`](https://stellar.expert/explorer/testnet/tx/c64038105c6b9025fb2f362a9daa7fe5aa8a99d40f71307d71efce18a8c9b5ab) | 6,431,822 |
| `execute_upgrade` (event `upgraded`, wasm_hash `89072c7f...`) | [`e5dfb3cc`](https://stellar.expert/explorer/testnet/tx/e5dfb3cc18656bc4b0de2ee2ad63eebd36afb48c385063e40364d13576bef636) | 6,449,467 |

`execute_upgrade` was accepted from ledger 6,449,096 to 6,466,376 (before that it fails with Timelocked, after it with ProposalExpired); it ran at 6,449,467, 2026-12-26 07:43 UTC. The agent-wallet and allowlist proofs above were recorded while the policy ran 0.2.0 (`ac17fb93`). `bun run verify` accepts `89072c7f` for them only after it finds this execute tx successful with an `upgraded` event for that hash (`verify.policyUpgrade`); the old proof files are unchanged.

## How a refused payment lands on chain

Simulation of a payment the policy refuses fails, so a normal client never submits it, and OZ Channels refuses transactions whose auth fails. The demo pays its own fees and builds the failing transaction's footprint by hand: the record-mode footprint of the failing transfer, plus the `__check_auth` footprint from an enforce-mode simulation of a sibling payment the wallet can make, plus the keys the policy reads for the rejected destination ([`footprint.ts#L40`](../scripts/demo/src/footprint.ts#L40), [`wallet.ts#L213`](../scripts/demo/src/wallet.ts#L213)). The transaction lands, fails, and its diagnostic events carry `Error(Contract, #39xx)` from the policy, which the verifier decodes ([`diagnostics.ts#L46`](../scripts/demo/src/diagnostics.ts#L46)).

## Labeled shortcuts

- **The 4+4 pair is a birthday pair**: two fresh keys that share the first and last 4 characters, which costs about 2^16 keys. It is not the cost of matching a fixed target with 4+4 (about 2^32).
- **The suffix-only lookalike is real**: ground against a fixed `REAL` address.
- **The 10-ledger delay** is the contract minimum, used only by the demo deployment.
