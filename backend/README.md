<div align="center">

<img src="../web/public/brand/doppel-mark.svg" alt="Doppel" width="96" height="96" />

# Doppel backend

**A mainnet indexer that spots address-poisoning dust as it lands, a pre-sign check API, and the attestor that lists confirmed poisoners on the testnet registry.**

It streams every Stellar Asset Contract `transfer` event from mainnet RPC (CAP-67: classic payments, path payments, `create_account` and merges all emit one), matches each dust payment against the recipient's recent real counterparties, attributes the lookalike to its funder ring, and, once an address passes a strict reporting gate, reports it to [`doppel-registry`](../contracts/README.md) in batches of 50. The same data answers `POST /v1/check` with GO, WARN or BLOCK before a wallet signs.

![runtime](https://img.shields.io/badge/runtime-Bun%201.4.4-111111)
![api](https://img.shields.io/badge/Fastify-5.12.10-111111)
![db](https://img.shields.io/badge/Postgres%2016%20%2B%20Prisma-7.10.1-111111)
![sdk](https://img.shields.io/badge/stellar--sdk-17.5.0-111111)
![tests](https://img.shields.io/badge/bun%20test-162%20pass%2C%2032%20skip-111111)

</div>

## How it fits

```mermaid
flowchart LR
  RPC[Mainnet RPC getEvents] --> IDX[indexer + backfill]
  IDX --> MATCH[detect: dust vs recent edges]
  MATCH --> PG[(Postgres)]
  PG --> DET[detector: getTransaction, funders, losses, campaigns]
  DET --> VET[vetting: directory, account facts]
  VET --> GATE{reportable?}
  GATE -->|yes| ATT[attestor] -->|report, 50 per call| REG[doppel-registry, testnet]
  KA[keepalive] -->|extend| REG
  PG --> API["/v1 feed, /v1/check"]
  API --> WEB[web app, CLI, wallet guard, agents]
  WEB -.->|passkey wallets| RELAY["/wallet/relay"] --> CH[OZ Channels, testnet]
```

Compose runs two processes from one image: `backend` (`ROLE=api`, HTTP only) and `worker` (`ROLE=worker`: indexer, backfill, detector, vetting, attestor, keepalive, cleanup). Worker CPU never stalls HTTP. Run exactly one worker, because the attestor and keepalive share one account sequence.

## Run and test

From the repo root (see [`../.env.example`](../.env.example); only `POSTGRES_PASSWORD` is required):

```bash
cp .env.example .env            # set POSTGRES_PASSWORD, e.g. openssl rand -hex 24
docker compose up -d --build    # postgres, backend (127.0.0.1:3702), worker
curl -s http://127.0.0.1:3702/healthz
```

Without `ATTESTOR_SECRET` the attestor and keepalive stay off and nothing is written on chain; detection, the feed and `/v1/check` still work, and `/v1/check` still sees every listing on the canonical registry. Without `CHANNELS_API_KEY`, `POST /wallet/relay` answers 503 `RELAY_DISABLED`. The project's own testnet stack runs with the key configured, so the relay is enabled there.

Without Docker: `cp backend/.env.example backend/.env`, set `DATABASE_URL`, then `bun install` at the root and `cd backend && bun run db:migrate && bun run dev`.

Hosted ($0): the API runs as one Vercel Bun function (`backend/vercel.json`, entry `serverless/server.ts`) against Neon's pooled URL, with `ROLE=api` so it reads indexer progress from the database. The worker runs as `bun run worker:once` from [`.github/workflows/worker.yml`](../.github/workflows/worker.yml) against Neon's direct URL (scheduled every 15 minutes; GitHub starts it every few hours in practice): one pass tails from the saved cursor to the tip within `ONCE_BUDGET_SEC`, then enrichment, the registry replay and retention pruning (`EDGE_RETENTION_HOURS=12` to fit Neon Free). It never runs the attestor. Live at [doppel-stellar-api.vercel.app](https://doppel-stellar-api.vercel.app/healthz).

Tests, captured 2026-12-24:

```
$ bun run test     # backend/, 16:10 UTC (same command the root runner uses)
 179 pass
 35 skip
 0 fail
Ran 214 tests across 13 files. [5.70s]
```

The skips are opt-in suites: `pipeline.db.test.ts` and `registry-replay.db.test.ts` need `TEST_DATABASE_URL` pointing at a database whose name contains `test`, and `registry.testnet.test.ts` needs `RUN_TESTNET_TESTS=1` because it writes a real report to the testnet registry with the attestor key.

## API

| Route | What | Code |
|---|---|---|
| `GET /health`, `/healthz` | DB and indexer lag; `degraded` past the lag threshold, still HTTP 200 | [healthRoutes.ts#L34](src/routes/healthRoutes.ts#L34) |
| `GET /v1/stats` | Totals, last 24 h by tier and variant, registry counts, indexer cursors | [feedRoutes.ts#L67](src/routes/feedRoutes.ts#L67) |
| `GET /v1/events` | Poisoning events, cursor-paginated, filter by tier and variant | [feedRoutes.ts#L75](src/routes/feedRoutes.ts#L75) |
| `GET /v1/poisoners`, `/v1/poisoners/:address` | Poisoners, with funder, merge target, events and registry status | [feedRoutes.ts#L92](src/routes/feedRoutes.ts#L92), [#L109](src/routes/feedRoutes.ts#L109) |
| `GET /v1/campaigns`, `/v1/campaigns/:id` | Funder rings | [feedRoutes.ts#L172](src/routes/feedRoutes.ts#L172), [#L194](src/routes/feedRoutes.ts#L194) |
| `GET /v1/evidence/:tx` | The stored edges of one transaction | [feedRoutes.ts#L234](src/routes/feedRoutes.ts#L234) |
| `POST /v1/check` | `{sender, destination, memo?, asset?}` to GO, WARN or BLOCK with reasons | [checkRoutes.ts](src/routes/checkRoutes.ts), [check.ts](src/services/check.ts) |
| `POST /v1/paid/check` | The same check, sold over x402 (exact scheme, Stellar). 503 `PAID_CHECK_DISABLED` unless `X402_PAY_TO` is set | [paidCheckRoutes.ts](src/routes/paidCheckRoutes.ts), [config/x402.ts](src/config/x402.ts) |
| `POST /wallet/relay` | Allowlisted Smart Account Kit transactions to OZ Channels (testnet) | [walletRoutes.ts#L55](src/routes/walletRoutes.ts#L55) |

**The registry decides "listed".** For every recipient, `/v1/check` also asks the canonical testnet registry's `is_listed` (a free simulation), and an on-chain listing wins over the local gate. So a fresh node with an empty database still answers BLOCK for a listed poisoner. If the registry cannot be asked in time, the check fails open to local data and says so: `signals.registry.checked: false`. `signals.listedSource` is `"registry"`, `"local"` or `null`. Settings in [`.env.example`](.env.example): `REGISTRY_CHECK_ENABLED` (default on, off in tests), `REGISTRY_CHECK_TIMEOUT_MS` (default 1,500), `REGISTRY_CHECK_CACHE_MS` (default 60,000). `/v1/stats` reports the registry's own count under `registry.onChain` (`listed`, `exact`, `reason`, `gap`, `paused`, `ledger`).

**Directory signals.** `/v1/check` uses the Stellar Expert directory (`/explorer/directory/<G>`) in two ways ([directorySignal.ts](src/services/directorySignal.ts)). When the database has no cached entry for the destination (a fresh node has none), it reads the entry live and feeds the tags into the shared `DIRECTORY_FLAG` (BLOCK on `malicious` or `unsafe`, unchanged). It also looks up the account that created the destination (the latest create_account the indexer stored, else the first creation Horizon knows). If that creator carries the `malicious` tag, it adds `CREATOR_FLAGGED`: WARN alone and BLOCK next to a lookalike reason (`LOOKALIKE`, `SUFFIX_LOOKALIKE`, `MUXED_LOOKALIKE`), because many `malicious` entries are scam token issuers, not poisoners. `signals.directoryCheck` is `{checked, role: "destination" | "creator" | null, name, creator}`; `checked: false` means the destination's entry could not be read and the verdict does without it (fails open). `signals.directory` keeps its `{name, tags}` shape. Requests carry only the address being checked, and a creator from Horizon is used only if it is a valid account id. The guards match the registry check: 1,500 ms per lookup, a 1 h LRU (404s included), at most 8 lookups in flight (beyond that the signal is missing), off in tests, and the request path never writes the DB cache. Settings: `DIRECTORY_CHECK_ENABLED`, `DIRECTORY_CHECK_TIMEOUT_MS`, `DIRECTORY_CHECK_CACHE_MS`.

**Counterfeit assets.** An optional `asset` (`native` or `CODE:ISSUER`, validated; anything else is 400 `VALIDATION_ERROR`) adds `COUNTERFEIT_ASSET` when a well-known code (USDC, EURC, AQUA, yUSDC, yXLM, case-insensitive) comes from an issuer other than the real one. WARN alone; BLOCK when the issuer is a lookalike of the real issuer (same first-4 or last-4 rule as recipients) or is listed in the registry or tagged `malicious`/`unsafe` in the Stellar Expert directory. The issuer lookup runs only for counterfeit assets, in parallel with the other signals, and fails open (`issuerFlagged: null`). `signals.asset` is `null` without an asset, else `{given, imitates, issuerFlagged}`. Real issuers come from each issuer's `stellar.toml` (source and read date in [`packages/check/src/asset.ts`](../packages/check/src/asset.ts)), mainnet only. Calls without an asset are unchanged. In this backend's indexed mainnet payments from 2026-12-17 to 2026-12-25, 17,908 were "USDC" not issued by Circle (64 issuers, 3,151 recipients, a lower bound), mostly spam with lure memos; no counterfeit issuer was a lookalike of the real one.

**The x402 paid check.** `POST /v1/paid/check` puts the `/v1/check` handler behind `@x402/fastify` 2.35.0. Paid requests are rate-limited before any facilitator call; the verdict is sent only after settlement, and a 4xx from the handler cancels settlement, so the payer is not charged for a bad request. Settings, validated at start (an invalid value stops the API with `FATAL: <variable> ...`): `X402_PAY_TO` (G or C address, muxed refused; empty turns the route off), `X402_PRICE` (default `$0.001`, USDC; atomic units when `X402_ASSET` is set), `X402_ASSET` (SEP-41 contract, for example the native XLM SAC), `X402_NETWORK` (`stellar:testnet` default, or `stellar:pubnet`), `X402_FACILITATOR_URL` (default `https://x402.org/facilitator`, https only except loopback). The route is not CORS-enabled for browsers. A facilitator failure reaches the client as a 502 carrying the facilitator's message, not a stack. One paid call settled on testnet: [`proofs/x402-paid-api.json`](../proofs/x402-paid-api.json).

**The on-chain count survives restarts and RPC retention.** It is replayed from the registry's own `reported`/`revoked`/`configured` events ([registryCount.ts](src/services/registryCount.ts)), and every page is saved with its cursor in one transaction: `RegistryReplay` holds the position, `RegistryListing` each address's expiry (a revoke is stored as 0). On start the API serves the saved count at once, then resumes from the saved cursor. Testnet RPC keeps about 7 days while a listing lives 30, so after the deployment leaves retention only a saved replay can stay exact. `exact` is true only when the replay applied the `configured` event and every ledger after it. Otherwise `reason` says why: `deploy_outside_retention` (the first scan started after the deployment, as on a fresh database after about 2026-12-30) or `retention_gap` (the saved cursor fell behind retention, for example after more than 7 days down; `gap` gives the lost ledgers, kept until a redeploy). An "out of range" from a provider whose retention still covers the cursor is retried, not counted as a gap. RPC `queryEvents` (beta, deeper history) would allow a backfill, but the public testnet RPC answers `method not found` (checked 2026-12-24), so it is not used.

Every input is validated with zod at the route (`zAddress` checks the strkey checksum). Errors are `{ success: false, error: { code, message }, data: null }`, never a stack. `GET /v1` is open CORS; browser `POST`s need an origin in `CORS_ORIGINS`.

Captured against the running stack on 2026-12-24 at 08:31 UTC:

```bash
curl -s -X POST http://127.0.0.1:3702/v1/check -H 'content-type: application/json' \
  -d '{"sender":"GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4","destination":"GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI"}' \
  | jq -c '.data | {verdict, reasons: [.reasons[].code], match: .match | {tier, pre, suf, address}, signals: .signals | {listed, dustedSender, destinationExists}}'
```
```json
{"verdict":"BLOCK","reasons":["KNOWN_POISONER","LOOKALIKE","DUSTED_SENDER","DESTINATION_MISSING"],"match":{"tier":"STRONG","pre":4,"suf":4,"address":"GDEHTVGUPAE6LF2YCREICCI7QIF6MYOYXJELTAZZILFHZS3V3VRUGKNI"},"signals":{"listed":true,"dustedSender":true,"destinationExists":false}}
```

The same sender to the real address it paid answers `GO` with `KNOWN_COUNTERPARTY`. An earlier run of the same pair at 08:16 UTC took 0.73 s (BLOCK) and 1.10 s (GO).

## Key files

| What | Where |
|---|---|
| RPC client: provider rotation, sticky failover, `getEvents` | [rpc.ts#L226](src/lib/stellar/rpc.ts#L226), [rpc.ts#L240](src/lib/stellar/rpc.ts#L240) |
| CAP-67 decode, and the spoof check: an event counts only if its emitter is the SAC of the asset it names | [decode.ts#L280](src/lib/stellar/decode.ts#L280), [decode.ts#L226](src/lib/stellar/decode.ts#L226) |
| A page that ends partway through an operation is trimmed and resumed from the last whole op | [ingest.ts#L126](src/services/ingest.ts#L126) |
| Dust matching (pure) | [detect.ts#L78](src/services/detect.ts#L78) |
| Live tail and retention handling | [indexer.ts#L29](src/workers/indexer.ts#L29), [indexer.ts#L138](src/workers/indexer.ts#L138) |
| On-chain listed count, persisted replay and gap detection | [registryCount.ts](src/services/registryCount.ts) |
| Directory signals in `/v1/check` (live read on a cache miss, `CREATOR_FLAGGED`, fails open) | [directorySignal.ts](src/services/directorySignal.ts), [check.ts](src/services/check.ts) |
| On-chain registry check in `/v1/check` (cached, fails open) | [check.ts#L109](src/services/check.ts#L109), [registryListing.ts#L52](src/services/registryListing.ts#L52) |
| Reporting gate (one SQL predicate used by the attestor and `/v1/check`) | [attestation.ts#L114](src/services/attestation.ts#L114) |
| Vetting: known services and issuers are held, unreachable directory fails closed | [vetting.ts#L22](src/services/vetting.ts#L22), [vetting.ts#L91](src/services/vetting.ts#L91) |
| Variant bit flags and batch planning | [attestation.ts#L18](src/services/attestation.ts#L18), [attestation.ts#L84](src/services/attestation.ts#L84) |
| Circuit breaker | [attestation.ts#L215](src/services/attestation.ts#L215) |
| Registry writes and reads (testnet) | [registry.ts#L105](src/lib/stellar/registry.ts#L105), [registry.ts#L208](src/lib/stellar/registry.ts#L208), [registry.ts#L234](src/lib/stellar/registry.ts#L234) |
| Relay allowlist and fee cap | [relay.ts#L183](src/services/relay.ts#L183), [relay.ts#L334](src/services/relay.ts#L334) |
| Corrections: `bun run registry-admin revoke "<reason>" G...` | [scripts/registry-admin.ts](scripts/registry-admin.ts) |

## The reporting gate

Nothing reaches the registry, or counts as `listed` in `/v1/check`, unless all of these hold ([attestation.ts#L114](src/services/attestation.ts#L114)):

- not suppressed, not a funder, not on `ReportExclusion`;
- attributed and vetted (a Stellar Expert entry with non-hostile tags, a home domain or issuer auth flags means hold; an unreachable directory leaves the row unvetted, so it fails closed);
- at least one STRONG event, created after the payment it imitates (an older account matching a new counterparty is the framing pattern) and within 30 days of its first dust;
- a census funder ring, a campaign of 5 or more, or 3 STRONG targets in 24 h;
- fewer than 20 distinct non-dust senders it never dusted, and settled for 10 minutes.

SUFFIX-only and MUXED-only addresses stay in the feed and answer WARN (`DETECTED_UNCONFIRMED`). A circuit breaker skips a run that would list too many addresses outside census rings. Each report lasts 30 days (518,400 ledgers) and is renewed while the address stays active.

## Claims and how to check them

| Claim | Check | Result (2026-12-24, 08:31 UTC unless noted) |
|---|---|---|
| The indexer keeps up with mainnet | `curl -s 127.0.0.1:3702/healthz \| jq -c '.data \| {status, indexer: .indexer.lagLedgers}'` | `{"status":"ok","indexer":0}` |
| It sees poisoning in volume | `curl -s 127.0.0.1:3702/v1/stats \| jq -c '.data \| {events: .events.total, last24h: .events.last24h, byTier24h: .events.byTier24h, poisoners: .poisoners.total}'` | 106,110 events since 2026-12-16, 15,746 in the last 24 h, all STRONG; 25,175 poisoners |
| Detections reach the registry | `curl -s 127.0.0.1:3702/v1/stats \| jq -c '.data.registry.onChain \| {listed, exact, paused, ledger}'` | `{"listed":25174,"exact":true,"paused":false,"ledger":6416420}` (09:50 UTC) |
| `/v1/check` reads the registry | `POST /v1/check` for the README pair, `jq -c '.data.signals \| {listed, listedSource, registry}'` | `{"listed":true,"listedSource":"registry","registry":{"contract":"CDT4WYV3...UCOGE","checked":true,"listed":true}}` (09:50 UTC). A fresh node with an empty database gives the same BLOCK (checked by the backend team) |
| A listing is on chain, not only in our DB | `stellar contract invoke --send=no ... -- is_listed --addr GDEH7BIL...GKNI` (see [contracts](../contracts/README.md#claims-and-how-to-check-them)) | `true` |
| One report call lists 50 addresses for 30 days | testnet tx [`87d965a9...`](https://stellar.expert/explorer/testnet/tx/87d965a9daeb86c5cea5e18c4b2378ba00113cedb664b6811ba30d4c12b06ae5) | `report(Vec[50], 518400, 1)`, fee 0.2720581 XLM |
| The relay fails closed | `curl -s -X POST 127.0.0.1:3702/wallet/relay -H 'content-type: application/json' -d '{}'` | 403 `ORIGIN_NOT_ALLOWED` without an allowed origin; 400 `INVALID_BODY` from `http://localhost:3200`. The relay is enabled on testnet (OZ Channels key configured), so the 503 `RELAY_DISABLED` branch did not fire |
| The relay carries a real passkey wallet | `cd web && E2E_PASSKEY=1 bun run test:passkey` (opt-in, spends relay fair-use fees) | 1 of 1 on 2026-12-24, run by its author (not part of the 64-test Playwright suite): OZ smart account [`CB3FXFZU...OQ3I`](https://stellar.expert/explorer/testnet/contract/CB3FXFZUDRNAAVC7U4QKP2AWSHC3H4JGUNE3XHGUSA44RPGTWUKQOQ3I) deployed through the relay with [threshold, Doppel]; the payment to a listed poisoner was refused by the Doppel policy during authorization with KnownPoisoner (`#3903`), so it was never submitted and has no tx; safe payment [`30e5d48d`](https://stellar.expert/explorer/testnet/tx/30e5d48df37741f494c093131d92785c8b59ece69562d920a74163f6617f2e5b) SUCCESS at ledger 6,415,619. On-chain proof from a separate run: [`d3851c25`](https://stellar.expert/explorer/testnet/tx/d3851c2577b6feda7766b4fb587a1bac59f4791cce2ff34cc3d306dc5157feae) FAILED with `#3903` (wallet [`CDP7I7CR...GGRX`](https://stellar.expert/explorer/testnet/contract/CDP7I7CRA2ZQX55VFQ3JYMFJW7JW6H4DWIZJ73U23SPGIAW2CPF5GGRX)) |

## Limits

- **Live detections are all STRONG so far.** The census found suffix-only losses on mainnet, but the live feed has recorded 0 SUFFIX events in its window (`byTier24h` shows only STRONG). The SUFFIX path is covered by tests and a recorded loss fixture.
- **MUXED cannot come from the event stream** (CAP-67 encodes a muxed id and a MEMO_ID identically); only `getTransaction` tells them apart.
- **A fresh database after about 2026-12-30 gets an inexact on-chain count** (`exact: false`, `reason: deploy_outside_retention`): the registry's deployment is then outside testnet RPC retention, and only listings reported in the last 7 days are counted. A node that saved its replay before then stays exact.
- **Public RPC keeps 7 days**, so history starts at most 7 days back, and backfill is slow on keyless providers. Set `RPC_URLS` to a keyed provider for speed.
- **The relay's daily cap is per process**, so several backend instances multiply it.
- AI-reviewed only, no professional audit. The review found 3 high, 10 medium and 9 low; the highs (listing after one event, framing, no corrections) are addressed by the gate above.
