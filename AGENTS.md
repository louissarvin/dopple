# AGENTS.md

A runbook for an AI agent or a judge working from a fresh clone of Doppel. Every step is a command with an expected result. Nothing here signs a mainnet transaction or needs a secret.

## Prerequisites

| Tool | Version used | Needed for |
|---|---|---|
| Docker with Compose | Compose 2.35 | backend, worker, Postgres |
| Bun | 1.4.4 (`engines`: >= 1.4) | install, tests, scripts |
| Node | >= 22.12 (24.9.0 used) | web production server |
| Stellar CLI | 30.1.0 | on-chain reads, contract build and tests |
| Rust | 1.100.1, plus `rustup target add wasm32v1-none` | contract tests only |
| jq, curl | any | the checks below |

## Environment

Root `.env` (read by `docker-compose.yml`). Copy the template and set one value:

```bash
cp .env.example .env
# POSTGRES_PASSWORD is required, e.g. the output of: openssl rand -hex 24
```

| Variable | Required | Default or effect |
|---|---|---|
| `POSTGRES_PASSWORD` | yes | none; compose refuses to start without it |
| `POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_PORT` | no | `doppel`, `doppel`, `5432` (bound to 127.0.0.1) |
| `APP_PORT` | no | `3702`, the API on 127.0.0.1 |
| `WORKER_CPUS` | no | `1.5` |
| `RPC_URLS` | no | three keyless public mainnet RPCs; a keyed provider makes backfill faster |
| `CORS_ORIGINS` | no | empty; only needed for browser POSTs to the API and the relay |
| `ATTESTOR_SECRET` | no | empty: the attestor and keepalive stay off and nothing is written on chain |
| `CHANNELS_API_KEY` | no | empty: `POST /wallet/relay` answers 503 `RELAY_DISABLED` |
| `DOPPEL_IMAGE` | no | `doppel-backend:local`; set another tag to run a second stack side by side (`docker compose -p <name> up -d --build`) without retagging the first |

Leave `ATTESTOR_SECRET` and `CHANNELS_API_KEY` empty. Detection, `/v1/check`, the feed and the web app all work without them, and the on-chain registry you read is the canonical one our attestor already fills. Never commit `.env`.

## The one command

```bash
docker compose up -d --build
```

This builds one image and starts `postgres`, `backend` (API on `http://127.0.0.1:3702`, applies migrations at start) and `worker` (mainnet indexer and jobs). The first build takes a few minutes.

Then the web app, in a second terminal:

```bash
bun install
cd web && bun run dev      # http://localhost:3200
```

### Web environment

The web app has its own variables, read from `web/.env` or the shell (template: `web/.env.example`):

| Variable | Default | Effect |
|---|---|---|
| `DOPPEL_API_URL` | `http://127.0.0.1:3702` | Server-side URL of the backend. **If you change `APP_PORT`, set this to match**, otherwise the web app silently reads whatever API runs on 3702 |
| `WEB_PORT` | `3200` | Port for `bun run dev` |
| `VITE_DOPPEL_RELAY_URL` | `http://127.0.0.1:3702/wallet/relay` | Relay URL the passkey wallet calls from the browser; change it with `APP_PORT` too |

Example for a second stack on other ports:

```bash
# root .env: APP_PORT=3712, POSTGRES_PORT=5442, DOPPEL_IMAGE=doppel-backend:judge
docker compose -p doppeljudge up -d --build
cd web && DOPPEL_API_URL=http://127.0.0.1:3712 VITE_DOPPEL_RELAY_URL=http://127.0.0.1:3712/wallet/relay WEB_PORT=3215 bun run dev
```

## Verify it runs

```bash
curl -s http://127.0.0.1:3702/healthz | jq -c '.data | {status, indexer: .indexer.lagLedgers}'
```

Expect `{"status":"ok","indexer":<small number>}`. `status` is `degraded` (still HTTP 200) while the indexer catches up to the mainnet tip.

```bash
curl -s http://127.0.0.1:3702/v1/stats | jq -c '.data | {events: .events.total, poisoners: .poisoners.total}'
```

On a fresh database, events appear within minutes of the live tail starting (on 2026-12-24 mainnet carried about 650 poisoning events an hour). `/v1/check` also asks the canonical testnet registry's `is_listed` for every recipient (cached, fails open), so listed poisoners answer BLOCK even on an empty database. The README's example pair works on a fresh node:

```bash
curl -s -X POST http://127.0.0.1:3702/v1/check -H 'content-type: application/json' \
  -d '{"sender":"GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4","destination":"GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI"}' \
  | jq -c '.data | {verdict, listedSource: .signals.listedSource, registry: .signals.registry.checked}'
```

Expect `BLOCK` with `listedSource: "registry"` and `registry: true` (until the listing expires around 2027-01-23). If testnet RPC is unreachable, `registry` is `false` and the check falls back to local data, which on a fresh node means GO. The registry's live count is in `/v1/stats` under `registry.onChain.listed` (25,174 at 09:50 UTC on 2026-12-24).

Your own worker also lists addresses in its local feed after the reporting gate's 10-minute settle period and vetting. To get a BLOCK pair from your own data, take a recent event and check its target against its poisoner:

```bash
E=$(curl -s 'http://127.0.0.1:3702/v1/events?limit=1' | jq -c '.data.items[0] | {sender: .target, destination: .poisoner}')
curl -s -X POST http://127.0.0.1:3702/v1/check -H 'content-type: application/json' -d "$E" | jq -c '.data | {verdict, reasons: [.reasons[].code]}'
```

Expect `BLOCK` with `LOOKALIKE`, plus `KNOWN_POISONER` when the poisoner is listed.

Read the canonical testnet registry directly, with no backend. Run it from a directory without a project `.env`; any funded testnet account works as the source, and nothing is signed:

```bash
stellar contract invoke --send=no --network testnet \
  --source-account GCPMPPLQ7SMWCMAFIGTHBCNLM2RWXXBQDY6EVKFORKLKSVHJIJKRSLFH \
  --id CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE \
  -- is_paused
```

Expect `false`. `is_listed --addr <G...>` returns `true` for an address from `/v1/poisoners` whose `registry.status` is `listed`. Listings last 30 days, so pick a current one.

CLI check, from the repo root (the plugin is not on `PATH` after `bun install`):

```bash
bun packages/cli/src/main.ts check <destination> --from <sender> --network mainnet --doppel-api http://127.0.0.1:3702; echo "exit $?"
```

Exit 0 is GO, 10 WARN, 20 BLOCK. To call it as `stellar doppel check`, run `cd packages/cli && bun run build && export PATH="$PWD/dist:$PATH"`.

## Tests

| Command | Where | Expected (2026-12-24) | Needs |
|---|---|---|---|
| `bun run test` | repo root | `7/7 suites passed`: 411 pass, 41 skip, 0 fail | `bun install` |
| `cargo test` | `contracts/` | 132 passed, 0 failed | Stellar CLI 30.x on `PATH`, `wasm32v1-none` target |
| `bun run test` | `web/` | 46 passed | `bun install` |
| `bun run verify` | repo root | `verify.done` with `"txs":37,"mismatches":[]`, exit 0 | network access to testnet RPC; no keys |
| `bun run census:verify --census evidence/census/full/results.json` | repo root | `"claims":55,"verified":55,"failed":0` | network access to the AWS public data lake |
| `bun run test:e2e` | `web/` | 64 of 64 (team run 2026-12-24, dev and production build, 0 retries, 0 flaky, 1 skipped: the opt-in passkey spec; see [docs/E2E_REPORT.md](docs/E2E_REPORT.md)) | backend up, system Chrome; `E2E_PORT` (default 3201) picks the dev-server port, `E2E_OUT` (default `test-results`) the output dir |
| `bun run test:wallet` | `web/` | 2 of 2 (team run 2026-12-24); signs a 1 XLM testnet payment from a friendbot-funded key | backend up |
| `E2E_PASSKEY=1 bun run test:passkey` | `web/` | 1 of 1 (run by its author 2026-12-24, not part of the 64); opt-in, deploys a smart account and spends relay fair-use fees | backend relay with `CHANNELS_API_KEY`, system Chrome |
| `bun run typecheck`, `bun run lint` | repo root | clean | |

The 41 skips in `bun run test` are opt-in suites. Do not enable these unless you mean to:

- `RUN_TESTNET_TESTS=1` writes a real report to the testnet registry with the attestor key.
- `DOPPEL_LIVE=1` (cli, agent, swk) spends friendbot testnet XLM.
- `TEST_DATABASE_URL` needs a separate database whose name contains `test`.
- `DATALAKE_LIVE=1` downloads from the data lake.

`bun run test` runs all 7 suites through `scripts/test-all.ts` even if one fails, then prints `N/7 suites passed`. The CLI suite has subprocess tests with a 5 s timeout; on a heavily loaded machine one can time out (exit 143). Rerun a single suite with `bun run --filter <package> test`.

## Optional: the passkey smart-account test

The default path above leaves `CHANNELS_API_KEY` empty. To exercise the passkey wallet end to end on testnet:

1. Get a free OZ Channels testnet key at https://channels.openzeppelin.com/testnet/gen (no login).
2. In the root `.env`, set `CHANNELS_API_KEY=<that key>` and `CORS_ORIGINS=http://localhost:3200,http://localhost:3201` (the dev app runs on 3200, the Playwright test on 3201). Do not commit it.
3. Restart the API so it reads them: `docker compose up -d backend`.
4. Check the relay is on: an empty body from the web origin now gets 400 `INVALID_BODY` instead of 503 `RELAY_DISABLED`:
   ```bash
   curl -s -X POST http://127.0.0.1:3702/wallet/relay -H 'content-type: application/json' -H 'Origin: http://localhost:3200' -d '{}' | jq -r .code
   ```
5. Run the test (real Chrome with a virtual WebAuthn authenticator; it creates a smart account and spends relay fair-use fees):
   ```bash
   cd web && E2E_PASSKEY=1 bun run test:passkey
   ```

Expected: 1 passed. It creates an OZ smart account with [threshold, Doppel], sees a payment to a listed poisoner refused by the policy during authorization with KnownPoisoner (`#3903`), so nothing is submitted, and lands a 1 XLM safe payment.

## Do not

- Run `bun run demo`. It deploys contracts and spends testnet funds; the recorded run is in `proofs/testnet.json`, and `bun run verify` checks it.
- Run any Prisma reset (`prisma migrate reset`, `db push --force-reset`). Migrations apply with `bun run db:migrate`.
- Leave `stellar/quickstart` running after `bun run demo:local`; it starves the indexer.

## Where things are

| Path | What |
|---|---|
| [`README.md`](README.md) | What Doppel is, evidence, architecture, claims |
| [`contracts/`](contracts/README.md) | `doppel-policy`, `doppel-registry`, `doppel-match` |
| [`backend/`](backend/README.md) | Indexer, detector, attestor, API |
| [`web/`](web/README.md) | Web app |
| [`packages/`](packages) | `check`, `swk`, `agent`, `cli` |
| [`deployments/testnet.json`](deployments/testnet.json) | Contract ids, roles, wasm hashes |
| [`proofs/`](proofs/README.md) | On-chain proof transactions |
| [`evidence/`](evidence/README.md) | Loss census and data-lake verification |
