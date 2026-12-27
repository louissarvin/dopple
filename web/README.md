<div align="center">

<img src="public/brand/doppel-mark.svg" alt="Doppel" width="96" height="96" />

# Doppel web

**Check an address before you pay it, watch poisoning land on mainnet in real time, and try the wallet guard on testnet.**

A TanStack Start app over the Doppel backend and the testnet contracts. Every backend call runs in a server function, so the browser never talks to the API directly and the backend's CORS list can stay empty. On-chain reads (`is_listed`, `threat`, the attestor's report events) go straight to testnet RPC from the server.

![react](https://img.shields.io/badge/React-19.2.3-111111)
![start](https://img.shields.io/badge/TanStack%20Start-1.149.0-111111)
![vite](https://img.shields.io/badge/Vite-7.3.1-111111)
![vitest](https://img.shields.io/badge/vitest-46%20passing-111111)

</div>

## Pages

| Route | What it does |
|---|---|
| `/` | What poisoning is, the live counters, how Doppel stops it |
| `/check` | Sender plus recipient to GO, WARN or BLOCK with reasons and the on-chain registry status. `?sender=...&destination=...` runs the check on arrival |
| `/radar` | Live events, campaigns and poisoners from the indexer, plus "On chain now": the attestor's latest `report` transactions read from testnet RPC events |
| `/radar/poisoner/$address` | One poisoner: funder, merge target, every dust event, and its registry entry read from chain |
| `/radar/campaign/$id` | One funder ring |
| `/protect` | Connect a testnet wallet through Stellar Wallets Kit wrapped by `withDoppel`, and try to pay a listed poisoner or a safe account. A passkey smart account (Smart Account Kit, [threshold, Doppel]) can be created and paid from on the same page (see below) |
| `/agents` | Runs an agent wallet in the browser on testnet: throwaway keys in the tab, one rule with the Doppel allowlist, threshold, Doppel policy and an OpenZeppelin spending limit. Refusals come from simulation and link to the recorded on-chain failures, which the server re-reads from testnet. Snippets for `@doppel/agent` and `@doppel/mcp` come from their READMEs |

Screenshots are in [`../docs/screenshots`](../docs/screenshots) and the root [README](../README.md#screenshots).

## Run

```bash
bun install          # at the repo root (workspaces)
cd web
bun run dev          # http://localhost:3200; WEB_PORT=3215 bun run dev for another port
```

The backend must be up on `http://127.0.0.1:3702` (`docker compose up -d` at the root).

| Variable | Default | Effect |
|---|---|---|
| `DOPPEL_API_URL` | `http://127.0.0.1:3702` | Server-side backend URL ([`.env.example`](.env.example)). If you change the backend's `APP_PORT`, set this too, or the app silently reads whatever API is on 3702 |
| `WEB_PORT` | `3200` | Port for `bun run dev` |
| `VITE_DOPPEL_RELAY_URL` | `http://127.0.0.1:3702/wallet/relay` | Relay the passkey wallet calls from the browser |

Production build:

```bash
bun run build
PORT=3201 node .output/server/index.mjs
```

## Test

```
$ bun run test       # vitest, captured 2026-12-24 09:50 UTC
 Test Files  9 passed (9)
      Tests  46 passed (46)
```

End to end, against the real backend and testnet (no mocks of the backend, contracts or chain):

```bash
bun run test:e2e     # Playwright with system Chrome (channel 'chrome'), dev server on 3201
E2E_PORT=3211 E2E_OUT=/tmp/doppel-e2e bun run test:e2e   # another port and output dir, e.g. if 3201 is taken
bun run test:wallet  # real sendPayment through the kit's Hana module wrapped by withDoppel; signs a testnet payment
```

The Playwright suite discovers live BLOCK, GO and WARN pairs from the backend on each run (listings expire, so nothing is hardcoded) and confirms the BLOCK pair with an independent `is_listed` simulation. The team's final run on 2026-12-24: 64 of 64 passed on a warm dev server and on a production build copy, with 0 retries and 0 flaky, and 1 skipped (the opt-in passkey spec); the keyboard spec passed 9 of 9 across 3 repeats, and every issue in the report is fixed. `test:wallet` passed 2 of 2 (BLOCK with zero signer calls; GO payment landed, latest testnet tx [`65261ebc...`](https://stellar.expert/explorer/testnet/tx/65261ebc77238c5172f6a4172eec41233c22a79c14361816f76c4d7e3a55e642)). Neither was rerun for this README. Full report: [`../docs/E2E_REPORT.md`](../docs/E2E_REPORT.md).

## Key files

| What | Where |
|---|---|
| Wallet guard: kit init with every module wrapped, then pay | [wallet.client.ts#L48](src/lib/wallet.client.ts#L48), [wallet.client.ts#L114](src/lib/wallet.client.ts#L114) |
| Server functions over the backend | [api.functions.ts#L74](src/lib/api.functions.ts#L74), [api.server.ts#L67](src/lib/api.server.ts#L67) |
| On-chain reads: `is_listed`, `threat`, report feed, policy story | [chain.server.ts#L19](src/lib/chain.server.ts#L19), [chain.server.ts#L33](src/lib/chain.server.ts#L33), [chain.server.ts#L64](src/lib/chain.server.ts#L64), [chain.server.ts#L122](src/lib/chain.server.ts#L122) |
| Contract ids, read from `deployments/testnet.json` | [deployments.ts](src/lib/deployments.ts) |
| Loss figures shown on the site | [verified.ts](src/data/verified.ts) |
| Passkey smart account through Smart Account Kit 0.11.1 and the backend relay | [passkey.client.ts#L71](src/lib/passkey.client.ts#L71), [passkey.client.ts#L104](src/lib/passkey.client.ts#L104) |

## Passkey wallet

`passkey.client.ts` creates an OZ smart account with Smart Account Kit, installs [OZ threshold(1), Doppel] on rule 0 at creation, deploys it through the backend's `/wallet/relay` (OZ Channels on testnet) and pays from it, so the refusal comes from the policy contract, not from the page.

`cd web && E2E_PASSKEY=1 bun run test:passkey` (`e2e/passkey-wallet.spec.ts`: real Chrome with a CDP virtual WebAuthn authenticator, live testnet through the relay) passed 1 of 1 in 34 s on 2026-12-24, after several debugging runs. It was run by its author; it is not part of the 64-test suite above. It is opt-in because it deploys a wallet and spends relay fair-use fees, and it needs the backend relay with a Channels key (see [`../AGENTS.md`](../AGENTS.md#optional-the-passkey-smart-account-test)). In that run:

- the smart account [`CB3FXFZU...OQ3I`](https://stellar.expert/explorer/testnet/contract/CB3FXFZUDRNAAVC7U4QKP2AWSHC3H4JGUNE3XHGUSA44RPGTWUKQOQ3I) was created with both policies; the policy's `params(wallet, 0)` returns `suffix_rule: true, use_registry: true`;
- the payment to a listed poisoner was refused by the Doppel policy during authorization with KnownPoisoner (`#3903`), before submission;
- a safe payment of 1 XLM to the registry admin account landed at ledger 6,415,619: [`30e5d48d...`](https://stellar.expert/explorer/testnet/tx/30e5d48df37741f494c093131d92785c8b59ece69562d920a74163f6617f2e5b) (SUCCESS, read back from Horizon testnet).

The deploy transaction hash was not logged; the contract itself is the evidence. A second run of the same test, for the demo script at 09:28 UTC, created [`CDDXTU5K...M2EG`](https://stellar.expert/explorer/testnet/contract/CDDXTU5KPX3FWMQYLU2EZQUVISEDW6KHANRRF4INY5IAY5XGOFRAM2EG) and paid [`b12e36d9`](https://stellar.expert/explorer/testnet/tx/b12e36d921300d80ac34caaf145e63466dca3cd7c26f3bb82c44714385199acb).

**On-chain proof of the refusal.** The in-app flow refuses before submitting; to prove the contract enforces it on chain, we submitted one anyway and it failed with KnownPoisoner. Using `e2e/failed-proof.ts` once (`E2E_PASSKEY=1 E2E_PASSKEY_PROOF=1`), the passkey signed the authorization in the page and the transaction was submitted without a final simulation: [`d3851c25`](https://stellar.expert/explorer/testnet/tx/d3851c2577b6feda7766b4fb587a1bac59f4791cce2ff34cc3d306dc5157feae) is FAILED at ledger 6,416,295 (2026-12-24 09:38:54 UTC) with `Error(Contract, #3903)` from policy `CCK74XVR...A5YF`, raised through passkey wallet [`CDP7I7CR...GGRX`](https://stellar.expert/explorer/testnet/contract/CDP7I7CRA2ZQX55VFQ3JYMFJW7JW6H4DWIZJ73U23SPGIAW2CPF5GGRX). That wallet's safe payment [`35ff7602`](https://stellar.expert/explorer/testnet/tx/35ff7602b3e1027912f17bb6d5a645f237d19076ea6c182def59ae0e60aa078f) succeeded. Passkeys are bound to the origin, so a passkey made on `localhost:3200` does not work on another host.

## Claims and how to check them

| Claim | Check | Result (2026-12-24) |
|---|---|---|
| `/check` blocks a live mainnet poisoner | open `/check?sender=GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4&destination=GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI` | BLOCK with `KNOWN_POISONER`, `LOOKALIKE`, `DUSTED_SENDER`, `DESTINATION_MISSING` (screenshot `check-block.png`) |
| The production build loads with no console errors | the screenshot run loaded `/`, `/check`, `/radar`, a poisoner page and `/protect` on the production build | 0 console errors |
| Unit tests pass | `bun run test` | 46 passed |
