<div align="center">

<img src="web/public/brand/doppel-mark.svg" alt="Doppel" width="120" height="120" />

# Doppel

**An address-poisoning firewall for Stellar: it refuses payments to lookalike addresses, on chain, before the money moves.**

Poisoners grind an address that shares the first or last characters of someone you pay, send you a tiny payment from it so it sits in your history, and wait for you to copy the wrong one. On Stellar this has cost 31 wallets 96,512.74 XLM across 41 verified losses in the past 13 months, and most of those lookalikes matched only the last four characters, which the usual "check the first and last four" advice misses. Doppel watches mainnet for poisoning dust, lists confirmed poisoners in an on-chain registry, and ships an OpenZeppelin smart-account policy that makes the wallet itself refuse a lookalike or a listed address. The same check runs before signing in classic wallets and the Stellar CLI.

![network](https://img.shields.io/badge/network-mainnet%20data%20%2B%20testnet%20contracts-111111)
![soroban](https://img.shields.io/badge/soroban--sdk-30.0.0-111111)
![OZ](https://img.shields.io/badge/OZ%20smart%20accounts-v0.8.0-111111)
![cli](https://img.shields.io/badge/Stellar%20CLI-30.1.0-111111)
![tests](https://img.shields.io/badge/tests-733%20passing-111111)
[![CI](https://github.com/louissarvin/dopple/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/louissarvin/dopple/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

[AGENTS.md](AGENTS.md) (runbook) · [Proofs on testnet](proofs/README.md) · [Loss evidence](evidence/README.md) · [Contracts](contracts/README.md) · [Backend](backend/README.md) · [Web](web/README.md)

</div>

> **In 60 seconds**
>
> - **What:** a firewall against address poisoning on Stellar. A mainnet indexer finds poisoners, a testnet registry lists them, and an OpenZeppelin smart-account policy makes the wallet refuse a lookalike or a listed address.
> - **Demo video (3 min):** [youtu.be/e1XMO9D48d0](https://youtu.be/e1XMO9D48d0): live mainnet data, the wallet guard with Albedo, a passkey account refusing `#3903`, the agent wallet, x402 and the on-chain proofs, all real footage.
> - **Live demo:** [doppel-stellar.vercel.app](https://doppel-stellar.vercel.app) (API: [doppel-stellar-api.vercel.app](https://doppel-stellar-api.vercel.app/healthz)). It runs on free tiers: the web app and API on Vercel Hobby, Postgres on Neon Free, and the mainnet indexer as a [GitHub Actions job](.github/workflows/worker.yml) scheduled every 15 minutes. GitHub's free scheduler starts it every few hours rather than every 15 minutes (runs on 2026-12-25/26 were 4 to 6 hours apart), and each run indexes from the saved cursor for up to 8 minutes, so the radar trails mainnet by a few hours. The hosted check compares against the last 12 hours of payments plus the on-chain registry (the local stack keeps 30 days). The hosted stack holds no signing key and writes nothing on chain.
> - **Run:** `cp .env.example .env` (set `POSTGRES_PASSWORD`), `docker compose up -d --build`, then `bun install && cd web && bun run dev`.
> - **Click:** on http://localhost:3200, open **Check an address** and press **Try a real poisoning case**, then **Run check** (BLOCK); open **Watch the live radar** for "On chain now"; open `/agents` and press **Run on testnet** to watch an agent wallet pay and refuse, live; open `/protect` to try the wallet guard and a passkey smart account (the passkey part needs an OZ Channels key, see [AGENTS.md](AGENTS.md#optional-the-passkey-smart-account-test)).
> - **Check it with nothing installed:**
>   - A payment the policy refused on chain: [`0754eea3`](https://stellar.expert/explorer/testnet/tx/0754eea3bc83cb8f4d286bebe0dc061d89ab89bde89fd2585c51f7d0bc0c01ef) failed with `#3903` KnownPoisoner, so no money moved.
>   - The deployed contracts match this source byte for byte (third-party rebuild): `curl -s https://sv.blocksmith.co/api/verification/v1/wasms/89072c7f3535d48dcf94300d8fd2838a11a5554b55daee589c9ccc2cc6755ad0.json | jq -r '.source_code_verifications[0].status'` prints `verified` (policy; registry and allowlist under [Live deployment](#live-deployment)).
>   - [CI](https://github.com/louissarvin/dopple/actions/workflows/ci.yml) runs the tests and rebuilds the deployed wasm on every push, and re-checks every on-chain proof against testnet daily.
> - **Check every proof yourself:** `bun install && bun run verify` replays all 50 proof transactions from testnet with no keys and prints `"mismatches":[]` for each set.
> - **Read the live registry:** `stellar contract invoke --send=no --network testnet --source-account GCPMPPLQ7SMWCMAFIGTHBCNLM2RWXXBQDY6EVKFORKLKSVHJIJKRSLFH --id CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE -- is_paused` prints `false`.

## Contents

- [The problem](#the-problem)
- [The solution](#the-solution)
- [The honest result](#the-honest-result)
- [What each party gets](#what-each-party-gets)
- [How it compares](#how-it-compares)
- [Try it in two minutes](#try-it-in-two-minutes)
- [The full lifecycle, one real case](#the-full-lifecycle-one-real-case)
- [Live deployment](#live-deployment)
- [Live evidence](#live-evidence)
- [The stack](#the-stack)
- [Integrations](#integrations)
- [Repo layout](#repo-layout)
- [Run locally](#run-locally)
- [If something is down](#if-something-is-down)
- [Architecture](#architecture)
- [Claims and how to check them](#claims-and-how-to-check-them)
- [What it costs](#what-it-costs)
- [What is real and what is not](#what-is-real-and-what-is-not)
- [Security](#security)
- [Hackathon](#hackathon)
- [Screenshots](#screenshots)
- [Disclaimers, license, AI use](#disclaimers)

## The problem

A poisoner watches public payments. When you pay someone, a bot grinds a fresh address whose strkey shares characters with that recipient, then sends you 0.001 XLM from it within seconds. Your wallet's history now shows two entries that look alike. The next time you copy "the address you paid last time", you may copy theirs. On Stellar the lookalike usually does not exist yet, so your wallet's payment creates it (`create_account`), and the ring merges the balance back to its funder minutes later.

Wallets that warn at all compare the first four and last four characters. Most real Stellar losses went to lookalikes that share only the last four.

| What we found | Source | Date |
|---|---|---|
| 41 losses, 43 operations, 31 victim wallets, 96,512.74 XLM ($5,741.82 at the day's price, leaving out two Nov 2025 losses with no price) from the six funder rings we track, over the full Horizon window | [`evidence/census/full/SUMMARY.md`](evidence/census/full/SUMMARY.md), [`results.json`](evidence/census/full/results.json) | window 2025-11-13 to 2026-12-23 |
| All 43 operations re-proven from raw mainnet ledger files in the AWS public data lake, with no Horizon or RPC in the loop: 43 of 43, 96,512.7367138 XLM | `bun run census:verify`, [`evidence/datalake/VERIFIED.md`](evidence/datalake/VERIFIED.md) | rerun 2026-12-24 |
| 28 of 41 losses went to lookalikes matching only the last 4 characters. A first-4-and-last-4 rule catches 13 of 41 | `results.json`, `.losses[].match.tier` | 2026-12-24 |
| Independent confirmation: Stellar Expert's public directory labels two of our six funder rings "Address Poisoning Attacker" (tags `malicious`, `unsafe`). They funded 30 of the 41 losses, including all 28 suffix-only ones (`GBC7NM...QQLU`). Check: `curl -s https://api.stellar.expert/explorer/directory/GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU \| jq '{name,tags}'` | [Stellar Expert directory API](https://api.stellar.expert/explorer/directory/GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU), `results.json` `.losses[].funder` | read 2026-12-24 |
| In 38 of 41 losses the victim's own wallet created the lookalike account; the ring merged the funds back after a median 17.6 minutes | `results.json` | 2026-12-24 |
| Largest single loss: 61,010.46 XLM on 2025-11-18, to a 4+4 lookalike | `results.json`, loss 1 | 2025-11-18 |
| Poisoning is constant: 15,746 lookalike dust payments in 24 hours from 25,175 poisoner addresses seen since 2026-12-16 | `GET /v1/stats` on the local indexer | 2026-12-24 08:31 UTC |
| "A key capable of signing a payment can sign for the account's full balance to any address." The Stellar CLI lists threat scanning and allowlists among what it does not enforce | [Stellar CLI authority model](https://developers.stellar.org/docs/tools/cli/agent-cli/reference/authority-model) | read 2026-12-24 |
| Agents paying over x402 have no spending policy to lean on: SDF's own x402 guide says "There is no policy layer for x402 on Stellar today", and lists the x402-MCP server for spending policies as in development | [Pay for APIs with x402](https://developers.stellar.org/docs/tools/cli/agent-cli/guides/pay-for-apis-x402), "Spending limits" | last modified 2026-10-29, read 2026-12-25 |
| The pool of targets is growing: MetaMask made Stellar a default network in Q3 2026, giving each of its 30 million accounts a Stellar address, and monthly payment volume on Stellar reached $18.5 billion in October | [SDF Q3 2026 report](https://stellar.org/blog/foundation-news/q3-2026-the-rail-put-to-work) | published 2026-11-16 |
| "Address poisoning protection" is an open issue on the Freighter (now Varial) backend, waiting on a scanning vendor | [stellar/freighter-backend#298](https://github.com/stellar/freighter-backend/issues/298), state `open`, opened 2026-03-17 | read 2026-12-24 |

## The solution

1. **On-chain policy.** [`doppel-policy`](contracts/README.md) is an OpenZeppelin v0.8 smart-account policy. Installed next to the OZ threshold policy, it refuses a transfer to a 4+4 lookalike of an address the wallet paid before (`#3902`), to a last-4 lookalike (`#3907`), to a muxed lookalike (`#3904`) and to anything listed in the registry (`#3903`). It can only block; the owner can always remove it.
2. **Threat registry.** [`doppel-registry`](contracts/README.md) holds listings in temporary storage with an explicit expiry, so a listing ends on its own. `is_listed` is a free read anyone can call.
3. **Mainnet indexer and detector.** The [backend](backend/README.md) streams every Stellar Asset Contract transfer event from mainnet RPC (CAP-67), matches each dust payment against the recipient's real counterparties, and traces the lookalike to its funder ring.
4. **Attestor.** Addresses that pass a strict gate (a 4+4 match, a known ring or a large campaign, vetted against known services, settled for 10 minutes) are reported to the testnet registry, 50 per call, for 30 days.
5. **Pre-sign check API.** `POST /v1/check` answers GO, WARN or BLOCK with reasons for any sender and recipient, and, given an optional `asset`, flags counterfeit copies of well-known assets. The same check can be sold per call over x402 (`POST /v1/paid/check`, off by default).
6. **Wallet guard for classic wallets.** [`@doppel/swk`](packages/swk/README.md) wraps any Stellar Wallets Kit module, so Varial (formerly Freighter), xBull, Hana and the rest refuse to sign a lookalike payment.
7. **CLI plugin.** [`stellar doppel`](packages/cli/README.md) checks before `stellar token transfer`; the exit code is the verdict.
8. **Loss verifier.** [`scripts/verify-losses`](scripts/verify-losses/README.md) proves each claimed loss from raw ledger files.
9. **Web app.** [`web`](web/README.md): check an address, watch the live radar, try the wallet guard and a passkey smart account on testnet, and run an agent wallet live in the browser (`/agents`).

The same check is also packaged for agents that pay ([`@doppel/agent`](packages/agent/README.md): an x402 hook and an MPP wrapper), and as a read-only MCP server any MCP agent can call before it pays ([`@doppel/mcp`](packages/mcp/README.md): `check_recipient`, `check_transaction_xdr`, `registry_status`). It is one more consumer of the rule above, not a separate product.

### Agent wallet with real limits

Agents are already poisoning targets: of eight x402 accounts on Stellar that [Fizzl checked in October 2026](https://fizzl.eu/research/x402-stellar-payments-october-2026/), four got a 4+4 lookalike 0.0001 XLM payment 10 to 15 seconds after their first transaction (none had paid one yet). The x402 facilitator [confirms the amount and recipient match the payment requirements](https://developers.stellar.org/docs/build/agentic-payments/x402/built-on-stellar), which says nothing about whether the recipient is a lookalike. A lookalike payment can also sit inside any budget, so a spending limit alone does not stop it.

Doppel's agent wallet is an OZ v0.8 smart account (the `c514d35e...` build Smart Account Kit recommends) where the agent key may only call the XLM SAC, under [threshold(1), Doppel, OZ spending limit of 5 XLM per 17,280 ledgers, about a day]. A second wallet adds Doppel's own allowlist policy ([`contracts/doppel-allowlist`](contracts/doppel-allowlist/src/lib.rs)), because OZ v0.8.0 ships none: the agent can pay only recipients the owner approved, and only the owner's rule can add one. The budget, the XLM-only scope, the merchant allowlist and the poisoner and lookalike check all run in the wallet's own `__check_auth`, so a compromised agent key cannot skip them. `doppelX402` and `doppelMpp` check the same merchant list before signing, as an early fail, and add a per-payment cap, which is client-side only. Details: [`scripts/demo/src/agent-wallet`](scripts/demo/src/agent-wallet/README.md), proofs in [`proofs/agent-wallet.json`](proofs/agent-wallet.json) and [`proofs/agent-allowlist.json`](proofs/agent-allowlist.json).

To see it without installing anything, open `/agents` in the web app and press **Run on testnet**. The browser makes throwaway keys, deploys a fresh wallet with all four policies on one agent rule, sends the 7 transactions that should land and simulates the 3 the wallet refuses (`#3903`, `#3221`, `#3930`), linking each refusal to its recorded failed transaction. Measured on 2026-12-27: about 48 seconds and 0.22 testnet XLM in fees. OZ runs a rule's policies in contract-address order and the allowlist comes first, so the runner starts with the poisoner on the owner's allowlist, as if copied from a poisoned history; Doppel still refuses it.

In plain terms:

- A smart wallet with Doppel will not pay an address that imitates someone it already pays, or a known poisoner, even if you paste it yourself.
- A classic wallet gets the same check before it is asked to sign.
- Everyone can read the list of poisoners on chain, for free.
- Every loss number here can be re-proven from Stellar's own ledger files.

### Counterfeit assets

A second kind of lure rides on the same dust payments: assets that copy a well-known code from another issuer. In the payments our worker indexed from mainnet between 2026-12-17 and 2026-12-25, 17,908 were "USDC" not issued by Circle, from 64 issuers to 3,151 recipients, about 1.8% of all USDC-coded payments in that window (a lower bound: identical repeats within 120 s are not stored). 13,963 of them landed on 2026-12-22 alone. One issuer, `GDGEWBPM...NCIP5`, sent 1,353 payments of millions of fake "USDC" with the memo "GoogleSummit Bonus" (tx [`0188435f`](https://stellar.expert/explorer/public/tx/0188435fbc9307f86a6aff81971af0d51cdd528bb40ba64ea5d6d69a2910e017)). Fake EURC was smaller (386 payments, 7 issuers). This is spam with huge amounts and lure memos, not 4+4 address poisoning; the harm is paying for, accepting or trusting a fake "USDC" as if it were real.

`/v1/check` takes an optional `asset` (`native` or `CODE:ISSUER`). A known code (USDC, EURC, AQUA, yUSDC, yXLM, matched case-insensitively) from the wrong issuer adds `COUNTERFEIT_ASSET`: WARN on its own, BLOCK when the issuer looks like the real one or is listed in the registry or tagged malicious in the Stellar Expert directory. Real issuers come from each issuer's own `stellar.toml`, with source URL and read date in [`packages/check/src/asset.ts`](packages/check/src/asset.ts); mainnet only. No counterfeit issuer in the window looked like the real one, so that BLOCK rule is preventive. The wallet guard and MCP tools do not pass an asset yet.

```bash
curl -s -X POST http://127.0.0.1:3702/v1/check -H 'content-type: application/json' \
  -d '{"sender":"GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4","destination":"GA233R5HB3T4UPNAJ75RNZBSRKJRXZHFEEN6NV3HRCC3KBVURN3LCN4V","asset":"USDC:GDGEWBPMPQTRAKMD4V4SOK3XZNIUGC5BYKFDKF73QSDAPPEMF72NCIP5"}' \
  | jq -c '.data | {verdict, reasons: [.reasons[].code], imitates: .signals.asset.imitates, issuerFlagged: .signals.asset.issuerFlagged}'
# {"verdict":"BLOCK","reasons":["COUNTERFEIT_ASSET"],"imitates":"USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN","issuerFlagged":true}
```

On 2026-12-25 the issuer was flagged (registry or directory), which raised the WARN to BLOCK; `issuerFlagged` is `null` if that lookup cannot be made.

### Doppel's own check, sold over x402

`POST /v1/paid/check` runs the same check behind [`@x402/fastify`](https://developers.stellar.org/docs/build/agentic-payments/x402) (exact scheme on Stellar). It is off unless `X402_PAY_TO` is set (503 `PAID_CHECK_DISABLED`); the free `/v1/check` is unchanged. The verdict is sent only after the facilitator settles, and a bad request cancels settlement, so the payer is not charged for it. On 2026-12-25 one paid call settled on testnet through the x402.org facilitator: 0.01 XLM to Doppel's revenue account, fee sponsored by the facilitator, tx [`00f19a1e`](https://stellar.expert/explorer/testnet/tx/00f19a1e940a5bb2bc7565f06422482b2d2eb0c17224b97435fda86d07543bbc). Before signing, the paying agent ran `doppelX402` on Doppel's own `payTo` (GO, with that address as its only allowed merchant and a cap equal to the price). The default price is `$0.001` in USDC; the proof used native XLM so friendbot funding was enough. There is no hosted paid endpoint. Proof: [`proofs/x402-paid-api.json`](proofs/x402-paid-api.json), re-checked by `bun run verify`.

## The honest result

| Claim | Status |
|---|---|
| The policy blocks each lookalike class on chain | **Holds.** Each refusal landed as a FAILED testnet transaction with its error code, and `bun run verify` re-checks all 37 proof transactions (0 mismatches on 2026-12-24) |
| Doppel's rule covers the real losses | **Holds for all 41.** Its matcher classifies all 41 census losses (13 STRONG, 28 SUFFIX). A first-4-and-last-4 rule would flag 13 |
| The registry fills itself from live mainnet data | **Holds.** 25,174 addresses listed on chain at 09:50 UTC on 2026-12-24 (`/v1/stats` `registry.onChain.listed`, exact); a live poisoner went from first dust to listed in about 10 minutes (see the lifecycle below) |
| It would have saved these 31 victims | **Not shown.** All 31 used classic accounts, not smart wallets. The policy needs an OZ smart account. The off-chain guard covers classic wallets only if the wallet adopts it |
| SUFFIX detection works on live traffic | **Not yet seen live.** The live feed has recorded only STRONG events in its window; SUFFIX is proven by tests, the census and testnet proof 2 |
| False positives are rare | **Estimated, not measured.** A wallet with H past recipients sees a SUFFIX false positive on about H in 1,000,000 new recipients; one passkey-signed `allow` overrides it |

## What each party gets

| Party | What they get |
|---|---|
| Wallet users | A wallet that refuses to pay a lookalike or a known poisoner, enforced by the account contract, not by a warning they can click through. |
| Smart-wallet builders (OZ, Smart Account Kit) | One `add_policy` call. It composes with the OZ threshold policy, cannot authorize anything on its own, and every privileged change waits a day in public. |
| Classic-wallet builders | `withDoppel(module)` for Stellar Wallets Kit, or the `@doppel/swk/core` checks without the kit. |
| Developers | A CLI plugin with exit codes 0, 10 and 20, a library, and the same guard for agents that pay. |
| Exchanges and services | `POST /v1/check` before a withdrawal, and a free on-chain `is_listed`. |
| The ecosystem | A public registry and feed of poisoners, and a verified loss dataset anyone can extend. |

## How it compares

| Approach | Example | Catches suffix-only lookalikes | Can be clicked through | Works for agents and contracts |
|---|---|---|---|---|
| Truncated display (first and last few characters) | Most wallets and explorers | No | Not a check | No |
| First-4-and-last-4 warning | The common wallet-side rule | No (13 of our 41 losses) | Yes | No |
| Guard contract you send through | A `guarded_send(to, amount)` wrapper | Depends on its rule | No, but calling the token directly skips it | Only for callers that route through it |
| Wallet transaction scanning | Blockaid in Varial (formerly Freighter) flags malicious contracts and transactions | Not its target: a payment to a fresh lookalike is an ordinary transfer | Yes | No |
| Custody dashboard screening | [Dfns Transaction Screening](https://dfns.co/article/transaction-screening): prefix, suffix and transposition matching that covers Stellar, and by its own description it "warns, but does not block" | Yes | Yes, by design | Not yet; its API is announced for later |
| **Doppel** | Account policy, registry, API, CLI, wallet and agent guards | Yes (28 of 41) | **No**: the account's own `__check_auth` refuses every transfer path, including a direct token call | Yes: `__check_auth`, x402 and MPP hooks, CLI exit codes |

Dfns cites a Carnegie Mellon measurement of 270 million poisoning attempts and at least $83.8 million drained on Ethereum and BSC. Doppel's census is the Stellar counterpart, re-proven from raw ledger files.

## Try it in two minutes

The hosted demo at [doppel-stellar.vercel.app](https://doppel-stellar.vercel.app) answers the same checks with a 12-hour history window (see the 60-second box). Part A needs only the Stellar CLI. Part B needs the local stack from [Run locally](#run-locally). The outputs below were captured on 2026-12-24.

### A. No backend at all

Run these from any directory (Stellar CLI 30 may warn that it reads `.env` files from parent directories; that is harmless here). Reads need a source account but sign nothing; any funded testnet account works.

```sh
R=CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE
SRC=GCPMPPLQ7SMWCMAFIGTHBCNLM2RWXXBQDY6EVKFORKLKSVHJIJKRSLFH
stellar contract invoke --send=no --source-account $SRC --id $R --network testnet -- is_listed --addr GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI
stellar contract invoke --send=no --source-account $SRC --id $R --network testnet -- is_listed --addr GDEHTVGUPAE6LF2YCREICCI7QIF6MYOYXJELTAZZILFHZS3V3VRUGKNI
stellar contract invoke --send=no --source-account $SRC --id $R --network testnet -- threat --addr GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI
```
```
true
false
{"expires":6933413,"first_seen":6415013,"last_seen":6415013,"variant":1}
```

The first address is a live mainnet poisoner; the second is the real account it imitates (same first 4 and last 4). `variant: 1` is STRONG. The listing expires at testnet ledger 6,933,413, about 30 days after it was reported. Listings expire, so after late January 2027 pick a current address from `/v1/poisoners`.

Confirm the deployed contracts are this source and resolve them by name:

```sh
stellar contract fetch --id CCK74XVRU4D6YKSYXQW4ZP7MEKPUUQCOM53AVPIJOF3HJ2LKPKH3A5YF --network testnet -o policy.wasm
stellar contract fetch --id $R --network testnet -o registry.wasm
shasum -a 256 policy.wasm registry.wasm
stellar registry fetch-contract-id unverified/doppel-policy --network testnet
```
```
89072c7f3535d48dcf94300d8fd2838a11a5554b55daee589c9ccc2cc6755ad0  policy.wasm
efd895ee266fb84c9521a70c4bc3a258bc2d21dbf730407fcbc0e4e04b3f0ffc  registry.wasm
CCK74XVRU4D6YKSYXQW4ZP7MEKPUUQCOM53AVPIJOF3HJ2LKPKH3A5YF
```

A clean `stellar contract build` of `contracts/` into an empty target directory gives the registry hash. The policy's 0.2.1 wasm records its build image and flags, so `scripts/ci/check-deployed.sh` rebuilds it with that metadata replayed, and CI checks both on every push.

Re-check every on-chain proof, keyless:

```sh
bun install && bun run verify
```
```
@doppel/demo verify: {"t":"2026-12-25T07:47:29.378Z","event":"verify.done","txs":37,"mismatches":[],"fallbacks":[]}
@doppel/demo verify: {"t":"2026-12-25T07:47:33.537Z","event":"agentWallet.verify.done","txs":5,"mismatches":[],"fallbacks":[]}
@doppel/demo verify: {"t":"2026-12-25T07:47:36.929Z","event":"agentAllowlist.verify.done","txs":7,"mismatches":[],"fallbacks":[]}
@doppel/demo verify: {"t":"2026-12-25T07:47:39.392Z","event":"x402Paid.verify.done","txs":1,"mismatches":[]}
```

### B. Against the local backend

```sh
curl -s http://127.0.0.1:3702/healthz | jq -c '.data | {status, indexer: .indexer.lagLedgers}'
```
```json
{"status":"ok","indexer":0}
```

The sender `GAPQ...LBD4` paid `GDEHTVGU...GKNI` on mainnet; `GDEH7BIL...GKNI` then dusted it ten times. Ask before paying the lookalike:

```sh
curl -s -X POST http://127.0.0.1:3702/v1/check -H 'content-type: application/json' \
  -d '{"sender":"GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4","destination":"GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI"}' \
  | jq -c '.data | {verdict, reasons: [.reasons[].code], match: .match | {tier, pre, suf, address}, signals: .signals | {listed, dustedSender, destinationExists}}'
```
```json
{"verdict":"BLOCK","reasons":["KNOWN_POISONER","LOOKALIKE","DUSTED_SENDER","DESTINATION_MISSING"],"match":{"tier":"STRONG","pre":4,"suf":4,"address":"GDEHTVGUPAE6LF2YCREICCI7QIF6MYOYXJELTAZZILFHZS3V3VRUGKNI"},"signals":{"listed":true,"dustedSender":true,"destinationExists":false}}
```

And the real one:

```sh
curl -s -X POST http://127.0.0.1:3702/v1/check -H 'content-type: application/json' \
  -d '{"sender":"GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4","destination":"GDEHTVGUPAE6LF2YCREICCI7QIF6MYOYXJELTAZZILFHZS3V3VRUGKNI"}' \
  | jq -c '.data | {verdict, reasons: [.reasons[].code]}'
```
```json
{"verdict":"GO","reasons":["KNOWN_COUNTERPARTY"]}
```

The same check from the CLI plugin, which exits 20 on BLOCK. After `bun install` it is not on your `PATH`, so run it from the repo root with Bun:

```sh
bun packages/cli/src/main.ts check GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI \
  --from GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4 --network mainnet --doppel-api http://127.0.0.1:3702; echo "exit $?"
```
```
BLOCK  1 recipient(s) on mainnet
  BLOCK GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI  imitates GDEHTVGUPAE6LF2YCREICCI7QIF6MYOYXJELTAZZILFHZS3V3VRUGKNI
        KNOWN_POISONER: Destination is a confirmed address poisoner
        LOOKALIKE: GDEH...GKNI imitates past counterparty GDEH...GKNI (first 4, last 4 chars match)
        DUSTED_SENDER: Destination sent dust to the sender
        DESTINATION_MISSING: Destination account does not exist; poisoners collect create_account sends and merge them away
exit 20
```

To use it as `stellar doppel check ...`, build the binary and put it on your `PATH`: `cd packages/cli && bun run build && export PATH="$PWD/dist:$PATH"`. `stellar plugin ls` then lists `doppel`. Both forms were run from a clean shell on 2026-12-24.

This works on a fresh instance too. `/v1/check` asks the canonical testnet registry's `is_listed` (a free, cached simulation), so a listed poisoner answers BLOCK even with an empty database; the backend team checked that on a fresh node. On this node the listing came from the registry as well, captured 2026-12-24 09:50 UTC:

```sh
curl -s -X POST http://127.0.0.1:3702/v1/check -H 'content-type: application/json' \
  -d '{"sender":"GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4","destination":"GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI"}' \
  | jq -c '.data.signals | {listed, listedSource, registry}'
```
```json
{"listed":true,"listedSource":"registry","registry":{"contract":"CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE","checked":true,"listed":true}}
```

If the registry RPC is unreachable, the check fails open to local data (`registry.checked: false`), so a fresh node then answers GO for this pair. The `LOOKALIKE` reason needs the sender's history, which a fresh node only has from the time its worker started.

## The full lifecycle, one real case

Mainnet poisoner `GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI`, funded by ring `GCWB3T`, on 2026-12-24. Every value is from `GET /v1/poisoners/GDEH7BIL...GKNI` and testnet reads made that day.

```mermaid
sequenceDiagram
  autonumber
  participant V as Victim GAPQ...LBD4 (mainnet)
  participant P as Poisoner GDEH7BIL...GKNI
  participant RPC as Mainnet RPC
  participant BE as Doppel worker
  participant REG as doppel-registry (testnet)
  participant API as Check API
  participant W as Wallet with Doppel
  V->>RPC: pays GDEHTVGU...GKNI (real counterparty)
  P->>V: 0.001 XLM dust, 20 s later
  RPC->>BE: CAP-67 transfer events (getEvents)
  BE->>BE: dust matches a counterparty of V: STRONG 4+4
  BE->>BE: funder GCWB3T (census ring), vetted, settled 10 min
  BE->>REG: report([50 addresses], 518400 ledgers, STRONG)
  W->>API: about to pay GDEH7BIL...GKNI?
  API->>W: BLOCK: KNOWN_POISONER, LOOKALIKE, DUSTED_SENDER, DESTINATION_MISSING
  W->>REG: is_listed (free read) = true
  W--xW: smart wallet: policy refuses with #3903 or #3902
```

1. **The real payment.** `GAPQ...LBD4` paid `GDEHTVGUPAE6LF2YCREICCI7QIF6MYOYXJELTAZZILFHZS3V3VRUGKNI` (mainnet tx `0ec638de...bbd1`).
   > Real: `.data.events[].realTxHash` on the poisoner route
2. **The dust.** 20 seconds later, at 07:41:47 UTC, `GDEH7BIL...GKNI` sent `GAPQ...LBD4` 0.001 XLM (tx `1e4ee4c6...9380`). It shares the first 4 and last 4 characters with the real counterparty. It sent 9 more over the next 22 minutes.
   > Real: `.data.events` (10 events, `tier: STRONG`, `pre: 4`, `suf: 4`, `delaySec: 20` on the first)
3. **Attribution.** The lookalike was created by `GCWB3T4M...XDJL` and later merged into it. That funder is one of the six census rings.
   > Real: `.data.funder`, `.data.mergedInto`, `.data.campaignId`
4. **Listing.** At 07:52:04 UTC, 10 minutes 17 seconds after the first dust, the attestor reported it with 49 others in testnet tx [`87d965a9...`](https://stellar.expert/explorer/testnet/tx/87d965a9daeb86c5cea5e18c4b2378ba00113cedb664b6811ba30d4c12b06ae5): `report(Vec[50], 518400, 1)`, fee 0.2720581 XLM.
   > Real: `.data.registry.txHash`; Horizon testnet `/transactions/87d965a9.../operations`
5. **Anyone can read it.** `is_listed` returns `true` and `threat` returns `expires 6933413`, with no backend involved ([Try it, part A](#a-no-backend-at-all)).
6. **Pre-sign check.** `/v1/check` from the victim answers BLOCK with four reasons, and GO for the real address ([Try it, part B](#b-against-the-local-backend)). The web app's `/check` shows the same ([screenshot](#screenshots)).
7. **The refusal.** A smart wallet running the policy refuses this payment with `#3903` (listed) or, if it had paid the real address, `#3902` (lookalike). This exact address was not paid from a test wallet; the same refusals are proven on testnet with other addresses in [proofs 3 and 4](proofs/README.md). A classic wallet wrapped with `withDoppel` throws `DoppelBlockedError` before the signer is called.

## Live deployment

| What | Where |
|---|---|
| `doppel-policy` 0.2.1 (testnet) | [`CCK74XVRU4D6YKSYXQW4ZP7MEKPUUQCOM53AVPIJOF3HJ2LKPKH3A5YF`](https://stellar.expert/explorer/testnet/contract/CCK74XVRU4D6YKSYXQW4ZP7MEKPUUQCOM53AVPIJOF3HJ2LKPKH3A5YF), wasm `89072c7f...755ad0`, upgrade delay 17,280 ledgers |
| `doppel-registry` 0.2.0 (testnet) | [`CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE`](https://stellar.expert/explorer/testnet/contract/CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE), wasm `efd895ee...3f0ffc`, delay 17,280 ledgers |
| `doppel-allowlist` 0.1.0 (testnet) | [`CAKHK5I3RBCZKSWZ2GVBGH2Y6KRGO2XDR5623XYIMWAR4BK2D3LDE7D3`](https://stellar.expert/explorer/testnet/contract/CAKHK5I3RBCZKSWZ2GVBGH2Y6KRGO2XDR5623XYIMWAR4BK2D3LDE7D3), wasm `c6fe550e...454924`, no admin, no upgrade |
| Policy upgrade (0.2.0 to 0.2.1), executed 2026-12-26 | Through the policy's own 17,280-ledger timelock, on the live contract id. Only the binary version changes; the new wasm `89072c7f...755ad0` records its build image, build flags and `source_repo`. Upload [`c79f8a6d`](https://stellar.expert/explorer/testnet/tx/c79f8a6d1a8e57103b4cf5b28b288d6143c2bfcdc7b697bf6492319d28873812), proposal [`7304d2e7`](https://stellar.expert/explorer/testnet/tx/7304d2e786bf9e1d59f391aba0239f0a5d3f383826aaa149d831bfbf416e0d16) (eta ledger 6,449,096), registry `unverified/doppel-policy@0.2.1` [`c6403810`](https://stellar.expert/explorer/testnet/tx/c64038105c6b9025fb2f362a9daa7fe5aa8a99d40f71307d71efce18a8c9b5ab), `execute_upgrade` [`e5dfb3cc`](https://stellar.expert/explorer/testnet/tx/e5dfb3cc18656bc4b0de2ee2ad63eebd36afb48c385063e40364d13576bef636) at ledger 6,449,467 (event `upgraded`). The agent wallet and allowlist proofs were recorded on 0.2.0; `bun run verify` accepts 0.2.1 for them only after confirming this execute tx and its event |
| Source verification | Policy, registry and allowlist: `verified` by the [Soroban Verifier](https://sv.blocksmith.co/query) on 2026-12-25 ([details](#how-stellar-is-used)) |
| Admin of both (single key) | [`GCPMPPLQ7SMWCMAFIGTHBCNLM2RWXXBQDY6EVKFORKLKSVHJIJKRSLFH`](https://stellar.expert/explorer/testnet/account/GCPMPPLQ7SMWCMAFIGTHBCNLM2RWXXBQDY6EVKFORKLKSVHJIJKRSLFH) |
| Attestor | [`GD4CLERVAN7NS2ITNXTBXBHBDOHRN7NHWJIO5OTJAJ4D5ZAZJXHZFVRA`](https://stellar.expert/explorer/testnet/account/GD4CLERVAN7NS2ITNXTBXBHBDOHRN7NHWJIO5OTJAJ4D5ZAZJXHZFVRA) |
| Stellar Registry names | `unverified/doppel-policy` (publish [`0c1d604d`](https://stellar.expert/explorer/testnet/tx/0c1d604df3c880e4239fc2aabcdfc586ad26509d9e5aae58c37da7706d1b1e8b), deploy [`d65fe69a`](https://stellar.expert/explorer/testnet/tx/d65fe69af999470e26b8f5ff44cb05ffa51ca0c1d3a2b15f587fadd45cb44d1b)), `unverified/doppel-registry` (publish [`6627af87`](https://stellar.expert/explorer/testnet/tx/6627af8792d41881f00d2d058f32d9a961d73078132bafe646eb5214d27d034d), deploy [`b2de0d3c`](https://stellar.expert/explorer/testnet/tx/b2de0d3c25d1801af01c31b85f9481f88ef30381a72b63a97a803bcdf8872048)), `unverified/doppel-allowlist` (publish [`9e027de1`](https://stellar.expert/explorer/testnet/tx/9e027de1a29b595c9d21dab2568efcd5c9801f7eb1a16df39842a80a543465c6), register [`1e27fae2`](https://stellar.expert/explorer/testnet/tx/1e27fae24c03ccdba07d1144f378e013b0954f0453b975a9f8d1b214e594cf96)) |
| Demo policy and registry (10-ledger delay, same wasm) | [`CC2IPFKZ...HUIF`](https://stellar.expert/explorer/testnet/contract/CC2IPFKZJMWZGD33CLM57HQPDUBDTW5SNN5DHDTA33BZB4ZARSDHFUIF), [`CALS3IBC...RLZN`](https://stellar.expert/explorer/testnet/contract/CALS3IBCVQWNKCXXHMZYH46NEWR5X7AB4BJ6DPD5S3KAA2KANFC4RLZN) |
| Demo OZ wallets A to F | [`proofs/testnet.json`](proofs/testnet.json) `.wallets`, e.g. A [`CDLJMDXX...M27P`](https://stellar.expert/explorer/testnet/contract/CDLJMDXXFES2JR4VIEIA2IB6KVVMDKH5MKSI4JGBCUEEQILHPBYXM27P) |
| Shared OZ contracts used | simple threshold [`CAZ2WFUD...VS4S`](https://stellar.expert/explorer/testnet/contract/CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S), Ed25519 verifier [`CAAVTMCB...HKN4`](https://stellar.expert/explorer/testnet/contract/CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4), account wasm `c514d35e...b9e1` |
| Superseded deployments (3 pairs, with reasons) | [`deployments/testnet.json`](deployments/testnet.json) `.superseded` |
| Mainnet contracts | None |
| Hosted web app or API | [doppel-stellar.vercel.app](https://doppel-stellar.vercel.app) and [doppel-stellar-api.vercel.app](https://doppel-stellar-api.vercel.app/healthz), free tiers, no signing key; the full stack also runs locally with one command |

## Live evidence

| Claim | Evidence |
|---|---|
| A suffix-only lookalike is refused on chain | FAILED with `#3907`: [`f75c7ce8`](https://stellar.expert/explorer/testnet/tx/f75c7ce8c75b86b5ed9aa0e91ba8b459917b9ad731ec94cfe1c4dc3cf8571a19) |
| A listed address is refused with no history | FAILED with `#3903`: [`0754eea3`](https://stellar.expert/explorer/testnet/tx/0754eea3bc83cb8f4d286bebe0dc061d89ab89bde89fd2585c51f7d0bc0c01ef) |
| An agent key cannot pay a 4+4 lookalike | FAILED with `#3902`: [`f06d5964`](https://stellar.expert/explorer/testnet/tx/f06d59645eca6695eb3c3b11c43c06f6454b99d585be7ebc7f4b0473f12634b8) |
| One timelocked upgrade patched three wallets | upgrade [`88f00bc0`](https://stellar.expert/explorer/testnet/tx/88f00bc00fa477d4324bc455970d23c2e05a047e974d7a64ff684beb0f53eab3), then `#3904` on A, B and C: [`c3e69bc7`](https://stellar.expert/explorer/testnet/tx/c3e69bc76972ed266dfe69c023c9dd9703a07b4b0fdd69707a601031087c1eea), [`9727352e`](https://stellar.expert/explorer/testnet/tx/9727352ea3315d0169e359640dade573ba6507b7c44a969db1805057470df333), [`bada4776`](https://stellar.expert/explorer/testnet/tx/bada4776d2fa390c372c08e5b8cf882f7ba3039535525fa6ff64c3760c29d110) |
| The owner can always leave | blocked, `remove_policy`, then paid: [`a8052020`](https://stellar.expert/explorer/testnet/tx/a8052020d5b7baf4f02480d5c6a78c590f21eb362fd94961b83d47c4042f59d0), [`0c0415dd`](https://stellar.expert/explorer/testnet/tx/0c0415ddf0b53b0b3fef6aefc0ddc6c0fccc329880437eafa1b9d9477bb60c97), [`af280bff`](https://stellar.expert/explorer/testnet/tx/af280bff311731ca8688be8206499d54063d6665af32925d263bfcf2fc70ca6c) |
| A lost key never freezes a wallet | backup key removes the lost one, then pays: [`366aabaa`](https://stellar.expert/explorer/testnet/tx/366aabaad8de0443bde1fa18ac70fb620ad271ede4463736dbb4f3593c5fcdd4), [`e7150091`](https://stellar.expert/explorer/testnet/tx/e71500916d9847633db20bac654f2d5850c0faf0b7c6d4bf9b0389d01017a3bd) |
| Mainnet detections reach the registry | attestor report of 50 mainnet poisoners: [`87d965a9`](https://stellar.expert/explorer/testnet/tx/87d965a9daeb86c5cea5e18c4b2378ba00113cedb664b6811ba30d4c12b06ae5); 25,174 listed on chain by 09:50 UTC on 2026-12-24 |
| A passkey smart account refuses a listed poisoner on chain | FAILED with `#3903` KnownPoisoner from the policy: [`d3851c25`](https://stellar.expert/explorer/testnet/tx/d3851c2577b6feda7766b4fb587a1bac59f4791cce2ff34cc3d306dc5157feae) (ledger 6,416,295, wallet [`CDP7I7CR...GGRX`](https://stellar.expert/explorer/testnet/contract/CDP7I7CRA2ZQX55VFQ3JYMFJW7JW6H4DWIZJ73U23SPGIAW2CPF5GGRX)). The in-app flow refuses before submitting; to prove the contract enforces it on chain, we submitted one anyway and it failed with KnownPoisoner. The same wallet's safe payment: [`35ff7602`](https://stellar.expert/explorer/testnet/tx/35ff7602b3e1027912f17bb6d5a645f237d19076ea6c182def59ae0e60aa078f) |
| A classic wallet signs a safe payment through the guard | GO payment through the kit's Hana module wrapped by `withDoppel` (latest of the 2/2 runs on 2026-12-24): [`65261ebc`](https://stellar.expert/explorer/testnet/tx/65261ebc77238c5172f6a4172eec41233c22a79c14361816f76c4d7e3a55e642) |
| An agent key pays within its daily budget, and is refused over budget and for a poisoner | wallet [`CCEEL4Y4...KCGU`](https://stellar.expert/explorer/testnet/contract/CCEEL4Y4BMG3SMFIAESWYINZXTZYPMPA5GUQG5YROIWANC4RH24BKCGU): 3 XLM and 1.5 XLM land [`31f6cf69`](https://stellar.expert/explorer/testnet/tx/31f6cf690771b2abce39d754c787b7cc20d9c5f4b06eadeb2b6060f4f17e60c0), [`41d052bb`](https://stellar.expert/explorer/testnet/tx/41d052bb269a24e61eee35273cb919836d2693c220a79da3249896973311aa50); 1 XLM over the 5 XLM budget FAILED with `#3221` from the OZ spending-limit policy [`fdf39b8f`](https://stellar.expert/explorer/testnet/tx/fdf39b8f6ae07312581c2b01aa0d98ccd9dec26b973e61e75620c3f1a6916cec); 0.4 XLM to a listed poisoner, inside the budget, FAILED with `#3903` from Doppel [`051d1b4c`](https://stellar.expert/explorer/testnet/tx/051d1b4c0cbe7bf65a3f364839de2980d6e0206986bb608c5fa76f693ab72d15) |
| An agent key pays only merchants the owner approved, enforced on chain | allowlist [`CAKHK5I3...E7D3`](https://stellar.expert/explorer/testnet/contract/CAKHK5I3RBCZKSWZ2GVBGH2Y6KRGO2XDR5623XYIMWAR4BK2D3LDE7D3) on wallet [`CD5ZUBTS...DKG4`](https://stellar.expert/explorer/testnet/contract/CD5ZUBTSLXPWBB4BH6ANHHQID6H5YZX7ZEA2VVRVTGGT4227XSRUDKG4): 1 XLM to the approved merchant lands [`da109ec9`](https://stellar.expert/explorer/testnet/tx/da109ec92be92dc1e8c74ad3f583e387d4cbada09945800dffe3a4ccbd286875); a payment to a fresh, unlisted, non-lookalike account within budget FAILED with `#3930` RecipientNotApproved [`498ff251`](https://stellar.expert/explorer/testnet/tx/498ff2518334165b2a2aa19f1aadbaeb8900b6e08c4c7ac6059cc5c90d4ee472); the owner approves a newcomer [`dfa71b76`](https://stellar.expert/explorer/testnet/tx/dfa71b767daded6dfb6bc510fb8fdcc7f785e29ff3312d2e48c088c951755de1) and the agent pays it [`e2fb4c6d`](https://stellar.expert/explorer/testnet/tx/e2fb4c6d4f304cd5aae28aeeacb640b6f51d5276eddc554489444a68e0f6c4b8) |
| Doppel's check is sold over x402 and paid on chain | `POST /v1/paid/check` settled 0.01 XLM to Doppel's revenue account through the x402.org facilitator, after the payer's `doppelX402` hook checked Doppel's own `payTo`: [`00f19a1e`](https://stellar.expert/explorer/testnet/tx/00f19a1e940a5bb2bc7565f06422482b2d2eb0c17224b97435fda86d07543bbc) |

All 10 proofs, 37 transactions: [proofs/README.md](proofs/README.md). The agent wallet adds 5 more in [proofs/agent-wallet.json](proofs/agent-wallet.json), the on-chain allowlist 7 more (including its upload and deploy) in [proofs/agent-allowlist.json](proofs/agent-allowlist.json) and the paid check 1 in [proofs/x402-paid-api.json](proofs/x402-paid-api.json); `bun run verify` checks all 50. The policy upgrade's 4 transactions are in [proofs/policy-upgrade.json](proofs/policy-upgrade.json); `verify` checks its `execute_upgrade` tx and `upgraded` event before it accepts the new policy wasm.

## The stack

| Layer | What | Version |
|---|---|---|
| Contracts | soroban-sdk, target `wasm32v1-none`, proptest | 30.0.0, 1.12.0 |
| Smart accounts | OpenZeppelin stellar-accounts (account, simple and weighted threshold wasm), Smart Account Kit | v0.8.0, 0.11.1 |
| CLI | Stellar CLI | 30.1.0 |
| Runtime | Bun, Node | 1.4.4, 24.9.0 (`engines` >= 22.12) |
| API | Fastify, `@fastify/helmet`, `@fastify/rate-limit`, `@fastify/cors` | 5.12.10, 13.2.1, 11.3.1, 11.4.3 |
| Validation, logs, jobs | zod, pino, node-cron | 4.6.7, 10.4.0, 4.6.0 |
| Database | PostgreSQL, Prisma with `@prisma/adapter-pg` | 16 (alpine), 7.10.1 |
| Stellar SDK | `@stellar/stellar-sdk` | 17.5.0 |
| Wallets | `@creit.tech/stellar-wallets-kit` | 2.8.0 |
| Agent payments | `@x402/fetch`, `@x402/core`, `@x402/stellar`; `@stellar/mpp`, mppx | 2.35.0; 0.7.1, 0.6.31 |
| Web | TanStack Start, Router, Query; React; Vite; Tailwind CSS; Motion; Nitro | 1.170.3, 1.172.1, 5.108.9; 19.2.3; 8.4.6; 4.1.18; 12.25.0; 3.0.26122300 |
| Tests | bun test, vitest, Playwright, cargo test | 1.4.4, 3.2.4, 1.66.1, rustc 1.100.1 |
| Language | TypeScript | 6.0.3 |

## Integrations

### How Stellar is used

**Soroban smart-account policy (OZ v0.8).**
- *What it does.* Every payment a Doppel wallet signs passes through `enforce` inside the account's `__check_auth`. It decodes the recipient from `transfer`, `transfer_from`, `approve`, SAC `mint`/`set_admin`, the account's own `execute`, or a timelocked decoder table, then compares it with the wallet's own payment history and the registry.
- *Why it is non-obvious.* OZ v0.8 skips its own signer check on any rule that has policies, so a careless policy becomes the only gate. Doppel checks signers itself, refuses to be a rule's only policy, and requires an approved signer policy beside it. OZ's crates pin soroban-sdk 28 while muxed contract (`W`) addresses need 30, so the three OZ types are hand-copied. Auth contexts can be declared and never run (OZ #1025), so only a real SAC transfer of at least 0.1 units teaches history. The upgrade, admin handover and decoder table all wait 17,280 ledgers and expire.
- *Key files.* [contracts/doppel-policy/src/lib.rs#L366](contracts/doppel-policy/src/lib.rs#L366) (`enforce`), [lib.rs#L386](contracts/doppel-policy/src/lib.rs#L386) (`install`), [check.rs#L74](contracts/doppel-policy/src/check.rs#L74) (signers), [check.rs#L151](contracts/doppel-policy/src/check.rs#L151) (recipient), [check.rs#L220](contracts/doppel-policy/src/check.rs#L220) (learning), [check.rs#L234](contracts/doppel-policy/src/check.rs#L234) (destination checks), [oz.rs#L1](contracts/doppel-policy/src/oz.rs#L1), [doppel-match/src/lib.rs#L45](contracts/doppel-match/src/lib.rs#L45).
- *Live.* 10 proofs on testnet ([proofs](proofs/README.md)); 144 contract tests run the real OZ account and threshold wasm with real ed25519 signatures and no `mock_all_auths`.

**Threat registry with temporary storage.**
- *What it does.* `report` lists up to 50 addresses with a lifetime; `is_listed` is a free, auth-free read.
- *Why it is non-obvious.* Listings live in temporary storage, so an expired one can never be auto-restored by simulation, and each carries its own `expires` ledger because anyone can extend a temporary entry's TTL. Lifetimes are clamped to `max_ttl`, since `extend_ttl` traps above it. `pause` is instant and fail-open; attestor rotation waits the delay, so the admin's ability to list is announced in advance.
- *Key files.* [contracts/doppel-registry/src/lib.rs#L187](contracts/doppel-registry/src/lib.rs#L187), [lib.rs#L286](contracts/doppel-registry/src/lib.rs#L286), [lib.rs#L271](contracts/doppel-registry/src/lib.rs#L271).
- *Live.* `is_listed` and `threat` in [Try it](#a-no-backend-at-all); 25,174 listings on chain at 09:50 UTC on 2026-12-24. `/v1/check` reads the same registry for every recipient (cached, fails open).

**CAP-67 event indexing on mainnet.**
- *What it does.* The worker streams `getEvents` for every SAC `transfer` event: classic payments, path payments, `create_account` and merges all emit one under CAP-67, with the memo in `to_muxed_id`.
- *Why it is non-obvious.* An event counts only if its emitting contract is the SAC of the asset it names, which drops spoofed events. A 5,000-event page can end in the middle of an operation's events; the page is trimmed to the last whole operation and resumed from that event id. A muxed id and a MEMO_ID look identical in the stream, so the MUXED variant needs `getTransaction`.
- *Key files.* [backend/src/lib/stellar/rpc.ts#L226](backend/src/lib/stellar/rpc.ts#L226), [decode.ts#L280](backend/src/lib/stellar/decode.ts#L280), [decode.ts#L226](backend/src/lib/stellar/decode.ts#L226), [ingest.ts#L126](backend/src/services/ingest.ts#L126), [detect.ts#L78](backend/src/services/detect.ts#L78).
- *Live.* `/healthz` lag 0 ledgers; 106,110 events indexed by 2026-12-24 08:31 UTC.

**Attestor and keepalive (testnet writes).**
- *What it does.* Reports gated poisoners to the registry and extends the registry's and policy's instance TTL when it drops below 7 days.
- *Why it is non-obvious.* One SQL predicate decides both what the attestor reports and what `/v1/check` calls listed, so the API and the chain apply the same rule (the chain catches up as the attestor works through its queue). A circuit breaker stops a run that would list an unusual number of addresses outside known rings.
- *Key files.* [backend/src/services/attestation.ts#L114](backend/src/services/attestation.ts#L114), [attestation.ts#L215](backend/src/services/attestation.ts#L215), [lib/stellar/registry.ts#L105](backend/src/lib/stellar/registry.ts#L105), [registry.ts#L234](backend/src/lib/stellar/registry.ts#L234).
- *Live.* [`87d965a9`](https://stellar.expert/explorer/testnet/tx/87d965a9daeb86c5cea5e18c4b2378ba00113cedb664b6811ba30d4c12b06ae5) and the "On chain now" feed on `/radar`.

**Muxed addresses (M and W).**
- *What it does.* The policy decodes destinations as `MuxedAddress`, keys storage by the base account, and blocks a muxed strkey that imitates a paid muxed address with a different base (`#3904`).
- *Why it is non-obvious.* A memo id can be ground to make an `M` address's suffix match in under a second, and a `MuxedAddress` cannot be a storage key.
- *Live.* Proof 5: `#3904` on three wallets after one upgrade.

**Stellar Wallets Kit and the CLI.**
- *What they do.* `withDoppel` decodes every operation and auth tree in an envelope before the kit's wallet is called. `stellar doppel` wraps `stellar token transfer`.
- *Key files.* [packages/swk/src/guard.ts#L12](packages/swk/src/guard.ts#L12), [transfers.ts#L40](packages/swk/src/transfers.ts#L40), [packages/cli/src/cli.ts#L268](packages/cli/src/cli.ts#L268).
- *Live.* The guarded GO payment [`65261ebc`](https://stellar.expert/explorer/testnet/tx/65261ebc77238c5172f6a4172eec41233c22a79c14361816f76c4d7e3a55e642); the CLI exit 20 above.
- *Also.* The same core guards agent payments: `doppelX402` aborts in x402's `onBeforePaymentCreation` and `doppelMpp` checks MPP recipients ([x402.ts#L39](packages/agent/src/x402.ts#L39), [mpp.ts#L51](packages/agent/src/mpp.ts#L51)); proof 4 uses it. On the seller side, the backend's `POST /v1/paid/check` sells the check over x402 ([paidCheckRoutes.ts](backend/src/routes/paidCheckRoutes.ts)); settled testnet payment [`00f19a1e`](https://stellar.expert/explorer/testnet/tx/00f19a1e940a5bb2bc7565f06422482b2d2eb0c17224b97435fda86d07543bbc).

**Stellar Registry.** All three contracts are named on testnet: `unverified/doppel-policy`, `unverified/doppel-registry` and `unverified/doppel-allowlist`, and `stellar registry fetch-contract-id` resolves them ([Try it](#a-no-backend-at-all)). Stellar Expert still shows no verification badge: it does not run its SEP-55 verification pipeline at the moment, per the registry team at the 2026-11-12 developer meeting.

**Source verification (Soroban Verifier).** The [Soroban Verifier](https://sv.blocksmith.co) (57Blocks, funded by a Stellar Community Fund build award, listed in stellar/ecosystem-resources) rebuilt all three deployed contracts from source in its pinned build environment (Stellar CLI 30.1.0, Rust 1.100.1) and published a byte-for-byte match on 2026-12-25, and again for the policy's 0.2.1 wasm on 2026-12-26, rebuilt in the build image the wasm itself records. The source was uploaded privately, so the verifier publishes only its SHA-256. A verdict means the source rebuilds to the deployed bytes; per the verifier's own terms it is not a security audit.

| Contract | Wasm | Source rebuilt | Published report |
|---|---|---|---|
| `doppel-policy` 0.2.1 (live) | `89072c7f...755ad0` | commit `4625528`, `contracts/` | [report](https://results.sv.blocksmith.co/reports/9c748eaa54fe84104ac23613eeafb9b9d852c9e8471a4d717e6062d8ab5cfaa9.json) |
| `doppel-policy` 0.2.0 (before the upgrade) | `ac17fb93...546286a` | commit `57267a7`, `contracts/` | [report](https://results.sv.blocksmith.co/reports/4d2317f0c7162309ed4e58164cc05b712198aafde5cbdb51996d5d308f616215.json) |
| `doppel-registry` | `efd895ee...3f0ffc` | commit `57267a7`, `contracts/` | [report](https://results.sv.blocksmith.co/reports/5e1fd9e91ab69ff442c3f2fa925cc1da9bf8dc712600ee02d7e83aeeed14ac48.json) |
| `doppel-allowlist` | `c6fe550e...454924` | `contracts/` as of 2026-12-25 | [report](https://results.sv.blocksmith.co/reports/55cbe90db0f0be7e002682d6d03699aa3b538cbe100ad478288907a88b68be0b.json) |

Check one yourself (any of the three hashes from [`deployments/testnet.json`](deployments/testnet.json) `.contracts.*.sourceVerification`), or paste the hash at [sv.blocksmith.co/query](https://sv.blocksmith.co/query):

```bash
curl -s https://sv.blocksmith.co/api/verification/v1/wasms/89072c7f3535d48dcf94300d8fd2838a11a5554b55daee589c9ccc2cc6755ad0.json \
  | jq -r '.source_code_verifications[0].status'   # verified
```

Our own reproducible-build scripts and the release workflow are in [docs/RELEASE.md](docs/RELEASE.md).

**AWS public Stellar data lake.**
- *What it does.* Proves each loss from `LedgerCloseMetaBatch` files: ledger header hash, tx set hash, result set hash, recomputed tx hash, operation and CAP-67 event.
- *Key files.* [scripts/verify-losses/src/ledger.ts#L71](scripts/verify-losses/src/ledger.ts#L71), [transfer.ts#L164](scripts/verify-losses/src/transfer.ts#L164).
- *Live.* 55 of 55 claims, rerun with an empty cache on 2026-12-24.

**OZ Channels relay for passkey wallets.** `POST /wallet/relay` forwards Smart Account Kit transactions to OZ Channels on testnet, after an origin check, a daily cap, an allowlist (OZ account deploys with Doppel, SAC transfers from OZ wallets, the wallet's own `execute`) and a resource-fee cap ([walletRoutes.ts#L55](backend/src/routes/walletRoutes.ts#L55), [relay.ts#L183](backend/src/services/relay.ts#L183)). It is tested on recorded real testnet payloads, and it is enabled on testnet: with the OZ Channels key configured, an allowed origin sending an empty body gets 400 `INVALID_BODY` instead of 503. The web app's passkey flow uses it: on 2026-12-24 `bun run test:passkey` created smart account [`CB3FXFZU...OQ3I`](https://stellar.expert/explorer/testnet/contract/CB3FXFZUDRNAAVC7U4QKP2AWSHC3H4JGUNE3XHGUSA44RPGTWUKQOQ3I) through the relay with [threshold, Doppel] on rule 0, saw the payment to a listed poisoner refused by the Doppel policy during authorization with KnownPoisoner (`#3903`) before submission, and sent a safe payment ([`30e5d48d`](https://stellar.expert/explorer/testnet/tx/30e5d48df37741f494c093131d92785c8b59ece69562d920a74163f6617f2e5b)). The in-app flow refuses before submitting; to prove the contract enforces it on chain, we submitted one anyway and it failed with KnownPoisoner: [`d3851c25`](https://stellar.expert/explorer/testnet/tx/d3851c2577b6feda7766b4fb587a1bac59f4791cce2ff34cc3d306dc5157feae).

## Repo layout

| Path | What |
|---|---|
| [`contracts/`](contracts/README.md) | `doppel-policy`, `doppel-registry`, `doppel-allowlist`, `doppel-match`, fuzz targets, lookalike grinder |
| [`backend/`](backend/README.md) | Indexer, detector, vetting, attestor, keepalive, `/v1` API, relay |
| [`web/`](web/README.md) | TanStack Start app: `/`, `/check`, `/radar`, `/protect`, `/agents` |
| [`packages/check/`](packages/check/README.md) | Matching rule and verdict table, shared vectors |
| [`packages/swk/`](packages/swk/README.md) | Stellar Wallets Kit guard |
| [`packages/agent/`](packages/agent/README.md) | The same guard for agents that pay (x402, MPP) |
| [`packages/cli/`](packages/cli/README.md) | `stellar doppel` CLI plugin and agent skill |
| [`packages/mcp/`](packages/mcp/README.md) | Read-only MCP server (`doppel-mcp`, stdio): `check_recipient`, `check_transaction_xdr`, `registry_status` for any MCP agent |
| [`scripts/demo/`](scripts/demo/README.md) | On-chain proofs and the keyless verifier |
| [`scripts/verify-losses/`](scripts/verify-losses/README.md) | Data-lake loss verifier |
| [`evidence/`](evidence/README.md) | Loss census and verification output |
| [`proofs/`](proofs/README.md) | Proof run on testnet |
| [`deployments/testnet.json`](deployments/testnet.json) | Contract ids, wasm hashes, roles, registry names |
| [`docs/`](docs) | [Manual test and demo script](docs/DEMO_SCRIPT.md), [E2E report](docs/E2E_REPORT.md), [screenshots](docs/screenshots) |
| [`docker-compose.yml`](docker-compose.yml), [`.env.example`](.env.example) | Postgres, API and worker |
| [`AGENTS.md`](AGENTS.md) | Runbook for agents and judges |

## Run locally

### One command

```sh
cp .env.example .env        # set POSTGRES_PASSWORD, e.g. openssl rand -hex 24
docker compose up -d --build
```

Postgres, the API on `http://127.0.0.1:3702` and the mainnet worker come up. No keys are needed: without `ATTESTOR_SECRET` nothing is written on chain, and without `CHANNELS_API_KEY` the relay answers 503. The indexer starts at the mainnet tip and backfills up to the 7 days public RPC keeps.

### Manual

```sh
docker compose up -d postgres
bun install
cp backend/.env.example backend/.env     # set DATABASE_URL to the compose Postgres
cd backend && bun run db:migrate && bun run dev
```

### Web

```sh
cd web
bun run dev                 # http://localhost:3200
```

Production build: `bun run build && PORT=3201 node .output/server/index.mjs`. The web app calls the backend from server functions, so the backend's CORS list can stay empty.

| Variable | Where | Default | What it does |
|---|---|---|---|
| `DOPPEL_API_URL` | web, server only (`web/.env` or the shell) | `http://127.0.0.1:3702` | The backend the web server calls. **If you change `APP_PORT`, set this too**, or the web app quietly talks to whatever runs on 3702 |
| `WEB_PORT` | web, `bun run dev` | `3200` | Dev server port |
| `VITE_DOPPEL_RELAY_URL` | web, browser | `http://127.0.0.1:3702/wallet/relay` | Relay the passkey wallet uses; change it with `APP_PORT` too |
| `DOPPEL_IMAGE` | root `.env`, compose | `doppel-backend:local` | Image tag for `backend` and `worker`; set a different one to run a second stack side by side (`docker compose -p <name>`) without retagging the first |

The relay only accepts browser origins listed in `CORS_ORIGINS`, so the passkey flow needs the web origin there (for example `http://localhost:3200`).

### Checks

```sh
bun run test                # 8/8 suites passed: 504 pass, 51 skip, 0 fail
cd contracts && cargo test  # 144 passed
cd web && bun run test      # 46 passed
bun run typecheck && bun run lint
```

All captured on 2026-12-24 (root and web at 09:50 UTC, contracts earlier that day with no contract changes since). `bun run test` runs every suite through `scripts/test-all.ts` and prints `N/8 suites passed` (8 since `@doppel/mcp` joined on 2026-12-25; root re-run then), so one failure no longer hides the suites after it.

The web app's dependencies are pinned to exact versions, and the root `bun.lock` is the only lockfile, so a fresh `bun install` gets the tested versions; per the team's run, a clean clone passed all 64 end-to-end tests (72 passed and 2 opt-in skips on 2026-12-27, after /agents was added). End to end against the real backend and testnet: [docs/E2E_REPORT.md](docs/E2E_REPORT.md) (64 of 64 Playwright tests passing on dev and production builds with 0 retries, 1 skipped (the opt-in passkey spec), every listed issue fixed, the wallet-guard testnet test at 2 of 2, latency before and after the backend fix, open issues). Opt-in and live, because they spend testnet funds or relay fair-use fees (the passkey test also needs `CHANNELS_API_KEY`, see [AGENTS.md](AGENTS.md#optional-the-passkey-smart-account-test)):

```sh
cd web && bun run test:wallet    # classic wallet through withDoppel, signs a testnet payment
cd web && bun run test:agents                       # /agents runner in Bun, live testnet (friendbot XLM)
cd web && E2E_AGENTS=1 bun run test:agents:browser  # presses Run on /agents in Chrome, live testnet
cd web && E2E_PASSKEY=1 bun run test:passkey   # passkey smart account through /wallet/relay, live testnet
```

## If something is down

| Symptom | Cause | What to do |
|---|---|---|
| `docker compose up` stops with "set POSTGRES_PASSWORD" | No root `.env` | `cp .env.example .env` and set it |
| `/healthz` says `degraded` | The indexer is more than the lag threshold behind the mainnet tip | Wait; backfill pauses until the live tail catches up |
| `/v1/check` gives GO for an address you know is bad | The registry read failed (`signals.registry.checked: false`, it fails open), or the address is not listed and your instance has not indexed that sender's history | Check testnet RPC reachability; for lookalikes, history starts when your worker starts (up to 7 days of backfill) |
| Your own feed shows few listed addresses | The local gate waits 10 minutes and needs vetting | `/v1/check` already reads the canonical registry, and `/v1/stats` reports its count under `registry.onChain` |
| Slow backfill, 429s in worker logs | Keyless public RPCs rate limit | Set `RPC_URLS` to a keyed provider |
| `POST /wallet/relay` returns 503 `RELAY_DISABLED` | No `CHANNELS_API_KEY` | Get a testnet key from OZ Channels; everything else works without it |
| `stellar contract invoke` prints a `dotenv_parent_resolution` warning or picks up odd settings | The CLI loads `.env` files from parent directories | Run it outside the repo |
| A listing in this README reads `false` | Listings last 30 days | Take a current one from `/v1/poisoners` |
| One suite fails under heavy load | Some subprocess tests have a 5 s budget | `bun run test` still runs all 8 and names the failing one; rerun it with `bun run --filter <package> test` |

## Architecture

```mermaid
flowchart LR
  subgraph MAIN[Stellar mainnet]
    TX[payments, dust, create_account, merges]
  end
  subgraph BE[Backend: Bun, Fastify, Prisma]
    IDX[indexer: getEvents, CAP-67] --> DET[detector: match, attribute, losses]
    DET --> VET[vetting and reporting gate]
    VET --> ATT[attestor and keepalive]
    API["/v1 feed and /v1/check"]
    RELAY["/wallet/relay"]
  end
  TX --> IDX
  BE <--> PG[(Postgres)]
  subgraph TEST[Stellar testnet]
    REG[doppel-registry]
    POL[doppel-policy]
    ACC[OZ smart accounts]
  end
  ATT -->|report| REG
  ACC -->|__check_auth| POL
  POL -->|is_listed| REG
  RELAY --> CH[OZ Channels] --> ACC
  WEB[Web app] --> API
  WEB -->|reads| REG
  SWK[withDoppel wallets] --> API
  SWK -->|is_listed| REG
  AG[CLI and agent guards] --> API
  AG -->|is_listed| REG
```

Detection runs on mainnet data; enforcement runs on testnet contracts. The worker keeps the last hour of real payment edges in memory, so matching a dust payment needs no database round trip. Each rule (`STRONG`, `SUFFIX`) is the same in Rust and TypeScript and tested against the same 59 live mainnet pairs.

## Claims and how to check them

| # | Claim | Check command | Result (2026-12-24 unless dated) |
|---|---|---|---|
| 1 | Every on-chain proof holds | `bun run verify` | `"txs":37`, then `"txs":5`, `"txs":7` and `"txs":1`, each `"mismatches":[]`, exit 0 |
| 2 | The deployed wasm is this source | `stellar contract fetch --id <id> --network testnet -o x.wasm && shasum -a 256 x.wasm`, and `stellar contract build` | `89072c7f...` (policy 0.2.1, rebuilt with its recorded build meta by `scripts/ci/check-deployed.sh` and by the Soroban Verifier), `efd895ee...` (registry, identical to a clean rebuild) |
| 2b | A third party rebuilt the same bytes | `curl -s https://sv.blocksmith.co/api/verification/v1/wasms/<wasm>.json \| jq -r '.source_code_verifications[0].status'` for the three hashes in `deployments/testnet.json` | `verified` for policy, registry and allowlist (Soroban Verifier, 2026-12-25) |
| 3 | Privileged changes wait a day | `stellar contract invoke --send=no ... --id CCK74XVR...A5YF -- upgrade_delay` | `17280` |
| 4 | Every loss is on mainnet as claimed | `bun run census:verify --census evidence/census/full/results.json` | 55 of 55 verified, 43 of 43 for the census |
| 5 | 41 losses, 43 ops, 31 victims | `jq -c '[(.losses \| length), ([.losses[].ops[]] \| length), ([.losses[].sender] \| unique \| length)]' evidence/census/full/results.json` | `[41,43,31]` |
| 6 | Most losses are suffix-only | `jq -c '[.losses[].match.tier] \| group_by(.) \| map({(.[0]): length}) \| add' evidence/census/full/results.json` | `{"STRONG":13,"SUFFIX":28}` |
| 7 | A live poisoner is listed on chain | `stellar contract invoke --send=no ... -- is_listed --addr GDEH7BIL...GKNI` | `true` |
| 8 | The API blocks it and passes the real address | `POST /v1/check` (Try it, part B) | `BLOCK` / `GO` |
| 9 | A guarded transfer fits mainnet limits | `cd contracts && cargo test -p doppel-policy --test policy mainnet_limits -- --nocapture` | worst case 4,602,476 CPU instructions, 3,924,892 bytes |
| 10 | A passkey wallet's refusal is enforced on chain | Horizon testnet `/transactions/d3851c25...` and RPC `getTransaction` | `successful: false`, ledger 6,416,295; diagnostic events decode to `#3903` KnownPoisoner from `CCK74XVR...A5YF` |
| 11 | Tests pass | `bun run test`; `cargo test`; `cd web && bun run test` | 504 + 144 + 85 = 733 passing (2026-12-28, fresh clone) |
| 12 | A counterfeit USDC from the live mainnet spam is refused | `POST /v1/check` with `"asset":"USDC:GDGEWBPMPQTRAKMD4V4SOK3XZNIUGC5BYKFDKF73QSDAPPEMF72NCIP5"` ([Counterfeit assets](#counterfeit-assets)) | `BLOCK` with `COUNTERFEIT_ASSET`, `imitates` Circle's USDC, `issuerFlagged: true` (2026-12-25) |
| 13 | A paid check settles on testnet | Horizon testnet `/transactions/00f19a1e...` | `successful: true`, ledger 6,431,398 |

## What it costs

| Item | Cost | Basis |
|---|---|---|
| One guarded transfer | 4.35M to 4.60M CPU instructions of the 400M mainnet limit; 26 entries read, 7 written | `mainnet_limits` test, worst case (muxed first payment) |
| A blocked lookalike | 3.07M CPU instructions in `__check_auth` | same test |
| `is_listed` | free (simulation) | read-only, no auth |
| One registry report of 50 addresses for 30 days | 0.2720581 XLM | testnet tx `87d965a9`, fee charged |
| The full proof run | 12.1258832 XLM in fees, 437 s | `proofs/testnet.json` |
| Running the stack | one laptop: Postgres, API, worker capped at 1.5 CPUs; keyless public RPC | `docker-compose.yml` |
| Testnet fees | paid in friendbot XLM, which has no market value | |

## What is real and what is not

| Part | Status |
|---|---|
| Poisoning data | Real mainnet events, indexed live by the local worker since 2026-12-16. |
| Loss numbers | Real mainnet transactions, re-proven from raw ledgers. Counted only for the six known funder rings and only within the Horizon window from 2025-11-13. A floor, not a total. |
| Contracts | Real, on **testnet only**. No mainnet deployment. |
| Registry contents | Real mainnet poisoners, listed on the testnet registry by our attestor. |
| Proofs | Real FAILED and SUCCESS transactions on testnet. The demo uses a 10-ledger delay (labeled) and a birthday pair for 4+4 (labeled: about 2^16 keys, not the 2^32 cost of matching a fixed target). The suffix-only lookalike is ground against a fixed address. |
| Hosting | Real, on free tiers: [doppel-stellar.vercel.app](https://doppel-stellar.vercel.app) (Vercel Hobby web and API, Neon Free Postgres, indexer as a GitHub Actions batch scheduled every 15 minutes, 12 hours of payment history). GitHub starts it every few hours in practice, so the radar trails mainnet by a few hours. No signing key is deployed. The demo video is at [youtu.be/e1XMO9D48d0](https://youtu.be/e1XMO9D48d0). The repository is public at [github.com/louissarvin/dopple](https://github.com/louissarvin/dopple). |
| Classic-wallet guard | Real kit 2.8.0 modules; the testnet test drives the real `sendPayment` with Hana's extension transport replaced by a friendbot-funded key. Not yet adopted by any wallet. |
| Passkey smart wallet in the web app | **Works on testnet, proven on chain.** The in-app flow refuses before submitting; to prove the contract enforces it on chain, we submitted one anyway and it failed with KnownPoisoner: tx [`d3851c25`](https://stellar.expert/explorer/testnet/tx/d3851c2577b6feda7766b4fb587a1bac59f4791cce2ff34cc3d306dc5157feae) is FAILED at ledger 6,416,295 (2026-12-24 09:38:54 UTC) with `Error(Contract, #3903)` from policy `CCK74XVR...A5YF`, raised through passkey wallet [`CDP7I7CR...GGRX`](https://stellar.expert/explorer/testnet/contract/CDP7I7CRA2ZQX55VFQ3JYMFJW7JW6H4DWIZJ73U23SPGIAW2CPF5GGRX), whose safe payment [`35ff7602`](https://stellar.expert/explorer/testnet/tx/35ff7602b3e1027912f17bb6d5a645f237d19076ea6c182def59ae0e60aa078f) succeeded. That proof was made once with `e2e/failed-proof.ts` (`E2E_PASSKEY=1 E2E_PASSKEY_PROOF=1`): the passkey signed the authorization in the page and the transaction was submitted without a final simulation. Separate runs of the normal flow (`cd web && E2E_PASSKEY=1 bun run test:passkey`, real Chrome with a virtual WebAuthn authenticator, through `/wallet/relay`), each refusing the poisoner before submission and landing a 1 XLM safe payment: by its author, wallet [`CB3FXFZU...OQ3I`](https://stellar.expert/explorer/testnet/contract/CB3FXFZUDRNAAVC7U4QKP2AWSHC3H4JGUNE3XHGUSA44RPGTWUKQOQ3I), safe payment [`30e5d48d`](https://stellar.expert/explorer/testnet/tx/30e5d48df37741f494c093131d92785c8b59ece69562d920a74163f6617f2e5b); and for the demo script at 09:28 UTC, wallet [`CDDXTU5K...M2EG`](https://stellar.expert/explorer/testnet/contract/CDDXTU5KPX3FWMQYLU2EZQUVISEDW6KHANRRF4INY5IAY5XGOFRAM2EG), safe payment [`b12e36d9`](https://stellar.expert/explorer/testnet/tx/b12e36d921300d80ac34caaf145e63466dca3cd7c26f3bb82c44714385199acb). Not part of the 64-test suite; opt-in, and it spends relay fair-use fees. |
| Live SUFFIX detection | Not seen in the live window. Only STRONG events so far. |
| Muxed detection from the stream | Not possible from events alone (CAP-67 encodes muxed ids and memo ids the same way). The policy's muxed rule is proven on chain. |
| Stellar Registry | Published under the `unverified` namespace. The deployed wasm carries no SEP-58 source metadata, so Stellar Expert shows no badge; the Soroban Verifier rebuilt all three contracts from uploaded source and published a byte-for-byte match. |
| x402 paid check | Real: one paid call settled on testnet for 0.01 XLM. Off by default; no hosted paid endpoint exists. |
| Counterfeit asset check | Real mainnet data. Only `/v1/check` reads the optional `asset`; the wallet guard and MCP tools do not pass it yet. The issuer-lookalike rule has not been seen on mainnet. |

## Security

### Keys

- No secret is in the repository. `.env` and `.env.*` (except the examples) are gitignored, and secrets are read from the environment only.
- The attestor key signs registry reports and keepalive `extend` calls, and nothing else. It cannot revoke, pause or touch the policy. The API process refuses to relay any transaction that names it.
- The registry and policy admin is one key, held in the developer's Stellar CLI keystore (`doppel-admin`). It never runs on the server. Corrections use it through `bun run registry-admin`.
- Demo keys go to `proofs/.keys/` (mode 0600, gitignored).

### Threat model

| Threat | Mitigation |
|---|---|
| A malicious policy upgrade drains or freezes wallets | Doppel never authorizes alone: it refuses to be a rule's only policy and requires an approved signer policy beside it. Upgrades wait 17,280 ledgers and are evented, so owners can leave. Residual: after the delay, new code is trusted |
| The owner gets locked in | `remove_policy`, `remove_context_rule` and `remove_signer` skip every check except one signer; proven on chain (proofs 7 and 10) |
| A leaked attestor key lists innocent addresses | Listings expire; the admin can `revoke_batch` and `pause` instantly; wallets can set `use_registry: false` or `allow` one address |
| Framing a service by sending it dust from a lookalike | The reporting gate requires the lookalike to be newer than the account it imitates, holds known services and issuers, and holds addresses with many organic senders |
| A lookalike paid first becomes "known" | Owners seed trusted addresses with `known`/`remember`; only real SAC transfers of at least 0.1 units teach history |
| Spoofed transfer events | Only events emitted by the asset's own SAC count |
| Relay abuse | Fails closed without a key, origin allowlist, daily cap, strict allowlist of call shapes, resource-fee cap, rate limit |
| Error details leaking | `NODE_ENV` defaults to production; clients get a code and message, never a stack |
| Injection | zod validation at every route with strkey checksums; Prisma or tagged-template SQL only |
| Postgres or API exposed | Both published on 127.0.0.1 only |

### Reporting a vulnerability

See [SECURITY.md](SECURITY.md): report privately through GitHub, not in a public issue.

### Audits

AI-driven reviews only; no professional audit.

- Contracts: one audit and three re-reviews (2026-12-23). Every original proof of concept is kept as a test that now asserts the fix (`contracts/doppel-policy/tests/audit_*.rs`). Still open and documented in [contracts Known limits](contracts/README.md#known-limits): the single admin key, strict mode off by default, the last-signer edge case from OZ, and that new code is trusted once the delay passes.
- Backend: one hardening review (2026-12-23). Its three high findings are addressed by the [reporting gate](backend/README.md#the-reporting-gate), vetting, the exclusion table, the circuit breaker and `registry-admin revoke`.

## Hackathon

### Submission

| | |
|---|---|
| Hackathon | Stellar Hacks: Full Orbit (DoraHacks, run by the Stellar Development Foundation) |
| Track | Open, single track |
| Deadline | 2026-12-29 20:00 UTC |
| Network | Stellar testnet (contracts), mainnet (data, read only) |
| Repository | [github.com/louissarvin/dopple](https://github.com/louissarvin/dopple) (public; CI on every push to `main`) |
| Demo video | [youtu.be/e1XMO9D48d0](https://youtu.be/e1XMO9D48d0) (3:00). Script and manual test by role: [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md) |
| BUIDL | [dorahacks.io/build/57137](https://dorahacks.io/build/57137) |

### Requirements

| Requirement | Where |
|---|---|
| Open-source repo with a README: what it does, who it is for, how to run it, what is unfinished or mocked | README: this file and [What is real and what is not](#what-is-real-and-what-is-not). The repository is public at [github.com/louissarvin/dopple](https://github.com/louissarvin/dopple) under the [MIT license](LICENSE) |
| Runs on Stellar, with contract ids or tx hashes | [Live deployment](#live-deployment), [Live evidence](#live-evidence), [`deployments/testnet.json`](deployments/testnet.json), [`proofs/testnet.json`](proofs/testnet.json) |
| Setup steps, env vars without secrets, one command to start | [Run locally](#run-locally), [AGENTS.md](AGENTS.md), [`.env.example`](.env.example) |
| Optional demo video | [youtu.be/e1XMO9D48d0](https://youtu.be/e1XMO9D48d0); [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md) has the script and a hand-test walkthrough per role |

### Judging criteria

| Criterion | How Doppel meets it |
|---|---|
| Working product (30) | One command starts the indexer and API; every number here comes from a command you can run; 733 tests pass; 50 on-chain proof transactions re-verify without keys; all three deployed contracts are source-verified by the Soroban Verifier. |
| Innovation (25) | The first address-poisoning check enforced by a Stellar smart account rather than a dismissable warning; a registry that lists mainnet poisoners for free on-chain reads; the suffix-only finding from a verified census; one timelocked upgrade that patches every installed wallet. |
| Market fit (25) | 41 verified losses and about 650 poisoning dust payments an hour on mainnet; an open issue on the Varial (formerly Freighter) backend asking for exactly this; Dfns shipped lookalike screening that covers Stellar in 2026, so institutions already pay for the warning, and Doppel adds the enforcement; drop-in guards for Smart Account Kit, Stellar Wallets Kit and the CLI. |
| Code quality (20) | Contracts tested on the real OZ wasm with real signatures and mainnet limits; Rust and TypeScript share one vector set; three AI audit rounds with the proofs of concept kept as tests; strict validation and fail-closed defaults in the backend. |

### Eligibility

- Built for this hackathon, from 2026-12-21 (research) and 2026-12-22 (code), inside the submission window that opened 2026-12-14. `backend/` and `web/` started from a generic starter template copied on 2026-12-22 and were rewritten.
- Credit and prior art: OpenZeppelin stellar-accounts (types hand-copied under MIT, credited in [`oz.rs`](contracts/doppel-policy/src/oz.rs#L1)); OZ `recipient_guard` (a fixed payee list on OZ `main` and `v0.9.0-rc.1`, not in v0.8.0; `doppel-allowlist` does the same job for v0.8 wallets, and Doppel complements both); EVM lookalike guards and the 4+4 warnings in other wallets.

## Screenshots

Captured 2026-12-24 from the production build (`bun run build`, served with `node .output/server/index.mjs`) against the local backend and testnet, at 1440 px wide. The page loads logged no console errors.

Landing, with live counters from the indexer:

![Landing](docs/screenshots/landing.png)

`/check`: the live mainnet case from the lifecycle above, blocked with four reasons:

![Check BLOCK](docs/screenshots/check-block.png)

`/radar`: live counts and "On chain now", the attestor's latest `report` transactions read from testnet RPC:

![Radar](docs/screenshots/radar-onchain.png)

A poisoner page: funder, merge target, hits and its registry entry read from chain:

![Poisoner](docs/screenshots/poisoner.png)

`/protect`: connect a testnet wallet wrapped by the guard and try to pay a listed poisoner:

![Protect](docs/screenshots/protect.png)

## Disclaimers

Doppel is independent and not affiliated with the Stellar Development Foundation, OpenZeppelin, Creit Tech or any wallet. A BLOCK means an address matches a poisoning pattern or a listing, not that a court or anyone else has judged its owner. Matching is exact on strkey characters: visually similar characters and prefix-only lookalikes are not caught. The contracts are AI-audited hackathon code on testnet; do not hold real value behind them. The passkey wallet uses Smart Account Kit, which describes itself as unaudited integration software.

## License

[MIT](LICENSE).

## AI use

Built with Claude Code: a lead session coordinated agents for research, contracts, backend, web, security reviews, end-to-end testing and these docs. People chose the idea, the detection rule, the threat model and every product decision. No language model runs in the product: detection, verdicts, listings and the policy are deterministic code.
