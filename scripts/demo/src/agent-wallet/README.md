# Agent wallet with real limits

**An OZ smart account where an agent key can pay, but only XLM, only within a daily budget, only to merchants the owner approved, and never to a registry-listed poisoner. Enforced on chain, proven on testnet.**

Stellar's x402 agent guide says: "There is no policy layer for x402 on Stellar today. The actual bound on an x402 agent's spending is the balance of the account it pays from." This folder builds that policy layer on chain: OZ's shared threshold and spending-limit policies, the canonical Doppel policy, and Doppel's own allowlist policy ([`contracts/doppel-allowlist`](../../../../contracts/doppel-allowlist/src/lib.rs)), because OZ v0.8.0 ships no recipient allowlist.

Agents are already poisoning targets. [Fizzl's October 2026 x402 study](https://fizzl.eu/research/x402-stellar-payments-october-2026/) checked eight x402 accounts on Stellar: four got a 0.0001 XLM payment from an address sharing the first and last four characters of an account they had just dealt with, 10 to 15 seconds after their first transaction (none had paid a lookalike yet). The x402 facilitator ["confirms the amount and recipient match the payment requirements"](https://developers.stellar.org/docs/build/agentic-payments/x402/built-on-stellar), so a lookalike `payTo` that the agent copied into its requirements settles normally. Budgets and allowlists alone do not catch it either: a lookalike can sit inside the budget. Here the refusal happens in the wallet's own `__check_auth`.

| Layer | Where it runs | What it refuses |
|---|---|---|
| Context rule `CallContract(XLM SAC)` | OZ v0.8 account | Any call by the agent key other than the native XLM contract |
| OZ v0.8 spending-limit policy, 5 XLM per 17,280 ledgers (about a day) | on chain, shared instance [`CC3CEYQA...YPA5`](https://stellar.expert/explorer/testnet/contract/CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5) | Transfers past the rolling budget, `#3221` SpendingLimitExceeded |
| Doppel policy | on chain, canonical [`CCK74XVR...A5YF`](https://stellar.expert/explorer/testnet/contract/CCK74XVRU4D6YKSYXQW4ZP7MEKPUUQCOM53AVPIJOF3HJ2LKPKH3A5YF) | Registry-listed poisoners `#3903`, lookalikes `#3902` / `#3907` |
| Doppel allowlist, approved recipients per (account, rule), at most 32 | on chain, [`CAKHK5I3...E7D3`](https://stellar.expert/explorer/testnet/contract/CAKHK5I3RBCZKSWZ2GVBGH2Y6KRGO2XDR5623XYIMWAR4BK2D3LDE7D3) | Transfers to anyone the owner did not approve, `#3930` RecipientNotApproved; any call other than `transfer`, `#3931` |
| OZ simple threshold(1) | on chain, shared instance `CAZ2WFUD...VS4S` | Doppel and the allowlist both refuse to sit on a rule without another policy beside them (`#3910`, `#3937`) |
| `doppelX402` / `doppelMpp` with `merchants` and `cap` | the agent process ([`@doppel/agent`](../../../../packages/agent/README.md)) | The same merchant list and a per-payment cap, checked before anything is signed, so a bad payment fails early instead of at simulation |

OZ policies are multi-tenant (state keyed by account and rule id), so this wallet shares the spending-limit instance that smart-account-kit published (wasm `9bc17db0...8189`, from its `docs/deployments-stellar-accounts-0.8-2026-10-25.md`) and the canonical Doppel policy. Policies on one rule are ANDed: a payment lands only if every one of them passes.

## Two wallets

The first wallet (proofs a to c, 2026-12-24) has [threshold, Doppel, spending limit] on the agent rule. The second (proofs d to f, 2026-12-25) adds the allowlist as a fourth policy. A fresh wallet keeps the first run's records and budget untouched.

### Wallet 1: budget and poisoner

[`CCEEL4Y4...KCGU`](https://stellar.expert/explorer/testnet/contract/CCEEL4Y4BMG3SMFIAESWYINZXTZYPMPA5GUQG5YROIWANC4RH24BKCGU), OZ v0.8.0 account wasm `c514d35e...`, funded with 20 XLM.

| Rule | Scope | Signer | Policies |
|---|---|---|---|
| 0 | Default | owner Ed25519 key | [threshold(1), Doppel] |
| 1 | `CallContract(XLM SAC)` | agent Ed25519 key | [threshold(1), Doppel, spending limit 50,000,000 stroops per 17,280 ledgers] |

### Wallet 2: on-chain merchant allowlist

[`CD5ZUBTS...DKG4`](https://stellar.expert/explorer/testnet/contract/CD5ZUBTSLXPWBB4BH6ANHHQID6H5YZX7ZEA2VVRVTGGT4227XSRUDKG4), same account wasm, funded with 20 XLM.

| Rule | Scope | Signer | Policies |
|---|---|---|---|
| 0 | Default | owner Ed25519 key | [threshold(1), Doppel] |
| 1 | `CallContract(XLM SAC)` | agent Ed25519 key | [allowlist [merchant], threshold(1), Doppel, spending limit 5 XLM per 17,280 ledgers], in the order they run |

In both wallets the agent key holds no XLM; a separate friendbot key pays fees, as a relayer would.

## Proofs (testnet, 2026-12-24)

| # | What | Result | Transaction |
|---|---|---|---|
| a | Owner adds the agent rule; agent pays the approved merchant 3 XLM, then 1.5 XLM (4.5 of 5 spent) | SUCCESS x3 | [`0eef50ec`](https://stellar.expert/explorer/testnet/tx/0eef50ec12809b5965f78e9b71aaa76321a6c6ca557adfc9fcb6553dbb2a739f), [`31f6cf69`](https://stellar.expert/explorer/testnet/tx/31f6cf690771b2abce39d754c787b7cc20d9c5f4b06eadeb2b6060f4f17e60c0), [`41d052bb`](https://stellar.expert/explorer/testnet/tx/41d052bb269a24e61eee35273cb919836d2693c220a79da3249896973311aa50) |
| b | Agent pays the same merchant 1 XLM more, over the budget | simulation `#3221`, then FAILED `#3221` from the spending-limit policy | [`fdf39b8f`](https://stellar.expert/explorer/testnet/tx/fdf39b8f6ae07312581c2b01aa0d98ccd9dec26b973e61e75620c3f1a6916cec) |
| c | Agent pays a registry-listed poisoner 0.4 XLM, which fits the 0.5 XLM left | simulation `#3903`, then FAILED `#3903` from Doppel | [`051d1b4c`](https://stellar.expert/explorer/testnet/tx/051d1b4c0cbe7bf65a3f364839de2980d6e0206986bb608c5fa76f693ab72d15) |

Proof c ran before proof b. Every hash, the expected and observed contract error, both simulation errors and the four setup transactions are in [`proofs/agent-wallet.json`](../../../../proofs/agent-wallet.json).

## Allowlist proofs (testnet, 2026-12-25)

| # | What | Result | Transaction |
|---|---|---|---|
| d | Owner adds the agent rule with allowlist [merchant]; agent pays the merchant 1 XLM | SUCCESS x2 | [`8325fe25`](https://stellar.expert/explorer/testnet/tx/8325fe25759e0f9992ff2dcb05bb63ea3facd0c1543b7134e896ce672414f162), [`da109ec9`](https://stellar.expert/explorer/testnet/tx/da109ec92be92dc1e8c74ad3f583e387d4cbada09945800dffe3a4ccbd286875) |
| e | Agent pays a fresh account that is not listed, not a lookalike and within budget | simulation `#3930` (1 XLM), then FAILED `#3930` from the allowlist (0.05 XLM) | [`498ff251`](https://stellar.expert/explorer/testnet/tx/498ff2518334165b2a2aa19f1aadbaeb8900b6e08c4c7ac6059cc5c90d4ee472) |
| f | The agent key signing `add_recipient` on its own rule is refused at simulation (OZ `#3002` UnvalidatedContext); the owner's rule 0 adds a newcomer, and the agent pays it 1 XLM | SUCCESS x2 | [`dfa71b76`](https://stellar.expert/explorer/testnet/tx/dfa71b767daded6dfb6bc510fb8fdcc7f785e29ff3312d2e48c088c951755de1), [`e2fb4c6d`](https://stellar.expert/explorer/testnet/tx/e2fb4c6d4f304cd5aae28aeeacb640b6f51d5276eddc554489444a68e0f6c4b8) |

The stranger in payment e is a fresh account, not listed and not a lookalike, and the payment fits the budget, so the refusal is the allowlist's. Its on-chain amount is 0.05 XLM, below Doppel's 0.1 XLM learning floor, so Doppel never writes history keys the hand-built footprint does not declare. That matters because policies run in contract-address order: on a first instance of the same wasm (`CCLIFDZX...6GAG`), Doppel ran before the allowlist, passed the 1 XLM payment, tried to record the recipient, and the attempt ([`7c53b11c`](https://stellar.expert/explorer/testnet/tx/7c53b11c5a25f2f2dfe486c6ac3bc0747e4a38763c20904821bc2200ffbd4104)) failed on that footprint miss, not on a policy code, so it is not a proof. On the recorded instance the allowlist runs first. Everything, including the upload and deploy of the allowlist and the agent's refused `add_recipient` simulation, is in [`proofs/agent-allowlist.json`](../../../../proofs/agent-allowlist.json).

Refused payments fail simulation, so a normal client never sends them. To put each refusal on chain, the script signs as the agent and submits once with a hand-built footprint and no final simulation, the same method as the main demo ([`../wallet.ts`](../wallet.ts), `failCall`).

## Check it

```
$ bun run verify      # repo root; keyless, reads testnet RPC
...
@doppel/demo verify: {"event":"verify.done","txs":37,"mismatches":[],"fallbacks":[]}
@doppel/demo verify: {"event":"agentWallet.verify.done","txs":5,"mismatches":[],"fallbacks":[]}
@doppel/demo verify: {"event":"agentAllowlist.verify.done","txs":7,"mismatches":[],"fallbacks":[]}
@doppel/demo verify: Exited with code 0
```

Or only this file: `bun run --filter @doppel/demo verify:agent-wallet`. [`verify.ts`](verify.ts) checks, for each of the 5 transactions, the status and the error code raised by the contract the record names (spending limit or Doppel). It then checks the wasm and TTL of the wallet and the four shared contracts, reads rule 1 back with `get_context_rule` (scope `CallContract(XLM SAC)`, one signer, all three policies) and reads `get_spending_limit_data` (50,000,000 per 17,280). For the allowlist file it checks 7 transactions (upload, deploy and the 5 proof txs) the same way, the allowlist wasm `c6fe550e...4924` and the wallet wasm, that rule 1 holds all four policies, and, through the allowlist's `recipients` view, that the merchant and newcomer are still approved and the stranger is not. A tampered expected code makes it exit 1.

## Rerun it

```bash
bun run --filter @doppel/demo agent-wallet
```

Testnet only (it refuses `DOPPEL_NETWORK=local`). It uses three friendbot-funded throwaway keys plus a fresh owner key, stores them 0600 under `proofs/.keys/agent-wallet-<time>/` (gitignored), and **overwrites** `proofs/agent-wallet.json`. The recorded run took 88 s and paid 0.198 XLM in fees. Before it starts, it checks that the shared contracts run the expected wasm and that the poisoner is still listed; the listing of `GDEH7BIL...GKNI` expires around 2027-01-23. Judges do not need to rerun it; `verify` is enough.

```bash
cd contracts && stellar contract build --package doppel-allowlist && cd ..
bun run --filter @doppel/demo agent-allowlist
```

The allowlist run deploys a new allowlist instance from the local build (or reuses `DOPPEL_ALLOWLIST_ID`), checks that it runs the local wasm, and **overwrites** `proofs/agent-allowlist.json`; keys go to `proofs/.keys/agent-allowlist-<time>/`. The recorded run took 68 s and paid 0.242 XLM in fees.

## Limits, plainly

- **The merchant allowlist is on chain; the per-payment cap is not.** OZ v0.8.0 ships threshold, weighted-threshold and spending-limit policies, none of which restricts recipients, so `doppel-allowlist` fills the gap for v0.8 wallets. OZ added a `recipient_guard` policy on its `main` branch on 2026-12-04 (in `v0.9.0-rc.1`, not in v0.8.0, and not deployed by Smart Account Kit). The client-side `merchants` check stays as an early fail. The per-payment `cap` exists only in the client; on chain the bound is the daily budget.
- **Muxed recipients resolve to their base.** Approving `G...` also approves every `M...` built on it, as Doppel does. For a custodial merchant (an exchange deposit account), the muxed id picks whose balance is credited, so an approved exchange base does not stop a payment to someone else's deposit id at that exchange. OZ's `recipient_guard` matches muxed addresses exactly instead.
- **The allowlist has no admin and cannot be upgraded.** A bug fix means a new instance and moving each rule to it.
- **The x402 settlement path from a smart account is not exercised here.** These proofs are direct SAC transfers signed by the agent key under rule 1, which is the same auth an x402 `exact` payment from this wallet would carry. The hook tests in `@doppel/agent` run the real x402 and MPP clients offline.
- The spending-limit policy counts every `transfer` amount on its rule, whatever the asset decimals; the rule is scoped to the XLM SAC so the budget is in stroops.
- Testnet only. smart-account-kit notes that its deployed OZ contracts come from later source revisions than its audit scope; Doppel is AI-audited only.

## Key files

| What | Where |
|---|---|
| Rule params: threshold, spending limit, Doppel (plus extras), sorted by address | [shared.ts#L19](shared.ts#L19) |
| Simulation capture, then force-submitted refusals | [shared.ts#L57](shared.ts#L57), [run.ts#L94](run.ts#L94), [run.ts#L100](run.ts#L100) |
| Allowlist deploy and proofs d to f | [allowlist.ts#L38](allowlist.ts#L38), [allowlist.ts#L108](allowlist.ts#L108), [allowlist.ts#L111](allowlist.ts#L111), [allowlist.ts#L131](allowlist.ts#L131) |
| Allowlist policy | [contracts/doppel-allowlist/src/lib.rs](../../../../contracts/doppel-allowlist/src/lib.rs) |
| Keyless verifier | [verify.ts#L11](verify.ts#L11), [verify.ts#L73](verify.ts#L73) |
| Shared contract ids, budget, payment amounts | [config.ts](config.ts) |
| Proof file schema | [schema.ts](schema.ts) |
