# Doppel end-to-end verification

> Published copy of the end-to-end verification report (2026-12-24). "web-ui", "web-data", "e2e" and "backend agent" are the AI agents that built those parts. The opt-in passkey test is reported in the root README.


Date: 2026-12-24 (UTC+7). Machine: MacBook Air, load average 15 to 25 during the run (backend indexer, a second project's stack, Docker).
Everything below ran against real services: the local backend on 127.0.0.1:3702 (docker compose, Postgres with about 3.6M edges) and Stellar testnet (registry `CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE`, policy `CCK74XVRU4D6YKSYXQW4ZP7MEKPUUQCOM53AVPIJOF3HJ2LKPKH3A5YF`). No mocks of the backend, contracts or chain.

## How to rerun

```bash
cd web
bun run test:e2e      # Playwright, system Chrome (channel 'chrome'), dev server on :3201 (reused if up; E2E_PORT overrides)
bun run test:wallet   # node-level wallet guard on testnet (friendbot key, real submit)

# against the production build (copy it out so a concurrent build cannot swap assets mid-run)
bun run build && cp -R .output /tmp/doppel-prod && PORT=3201 node /tmp/doppel-prod/server/index.mjs &
bun run test:e2e      # reuses the server on 3201
# E2E_PORT=3211 E2E_OUT=/tmp/pw-out bun run test:e2e   runs beside another server or run on 3201
```

`e2e/global-setup.ts` first waits for backend /healthz (up to 5 min, the container was restarted several times during this work), then warms the dev server by loading 5 routes in Chrome (skip with `E2E_NO_WARMUP=1`; see "Cold dev server" below), then discovers live data before every run instead of hardcoding addresses, because listings expire and the feed moves:
- BLOCK pair: walks the latest 60 events, keeps a poisoner whose backend registry status is `listed`, whose `/v1/check` from its target answers BLOCK with LOOKALIKE, and which an independent `is_listed` simulation (built with `@stellar/stellar-sdk` in `e2e/real.ts`, not the web code) confirms on chain.
- GO pair: the same target plus the address it really paid (`imitates`, from the event's `realTxHash`), required to answer GO with KNOWN_COUNTERPARTY.
- WARN pair: the same sender plus a detected poisoner that is not listed, required to answer WARN with DETECTED_UNCONFIRMED.
The fixtures land in `web/e2e/.cache/fixtures.json` (gitignored).

Example fixtures from the last run, re-confirmed with the stellar CLI 30.1.0 (`stellar contract invoke` of `is_listed` on the registry, testnet, simulation only):

| Role | Address | is_listed |
|:-|:-|:-|
| BLOCK destination (listed poisoner) | GC7AVFWD2KJZTDFCQK2DZRSZN4KPURU672PIPVCDLCIQP3OGKO4RI7CN | true |
| GO destination (real counterparty) | GC7ANIOVX27Z6CL3U2PSVWDCJUEEEUKNIYSFGU2BXPROE3L7Q5GNI7CN | false |
| WARN destination (detected, unconfirmed) | GDIJRKWQR3BCSBOFFNNO4Z77FP6ZK7DTCXWRJOASMHMU26D6UQ7AXJUK | false |
| Sender (dusted wallet) | GAYNE4JVKO5HCA3HBMXJYSWU7X33JLDSUJTHEZXM4KCHFGSR746KFN63 | |

On top of the discovered pairs, `/check with an active sender` pins the heavy-history wallet GBMQPBNAK76JE3WL2XIPJWLLRRF2GTHV6EZAFUHYVYULC26IHMO2OB4C (BLOCK against listed GBFF6YDVPIRSA2QLCY3YYJUPJBMUVBXJRYPM7TL2ZKLPJKOJTUSBAQ63, GO against its real counterparty GBFFSKBDGVK5XURFLJIJAKJAWG2NNN3SW7NWAXBP2IZLJN4QOEPEAQ63). The test first asserts the pinned poisoner is still listed on chain, then requires the verdict within the web's 20 s timeout.

Earlier runs used other live pairs (for example GBFF6YDVPIRSA2QLCY3YYJUPJBMUVBXJRYPM7TL2ZKLPJKOJTUSBAQ63, listed, registry report tx a45052e56e581b56b4850abb71674d871f3e456965c3bb19dae7d83cebbfc87f).

## Web E2E (Playwright, 64 tests)

Final runs (1 retry allowed, none used):

Final runs (Dec 24, 17:00 to 17:30, after the fresh-clone judge fixes: exact web dependency pins, regenerated root bun.lock, backend /v1/check consulting the on-chain registry, /v1/stats registry.onChain, web-data's reconcileWithRegistry and new Signals wording; 1 retry allowed except the keyboard tests, which run with 0 retries; console warnings fail tests as well as errors):

| Server | Result | Time |
|:-|:-|:-|
| Warm dev server (`vite dev` on 3211, output outside the repo) | 64 passed, 0 flaky, 0 failed, 1 skipped | 3.3 min |
| Fresh production build copy (`PORT=3211 node <copy>/server/index.mjs`) | 64 passed, 0 flaky, 0 failed, 1 skipped | 2.8 min |

No retry was used in either run. The skipped test is the opt-in passkey spec (`E2E_PASSKEY`, live testnet spend), not part of the 64.

Before the runs, in web/: tsc clean, eslint 0 errors (7 warnings), vitest 46 of 46 (9 files).

Changes for this round:
- The hero stat is now "Listed on chain" with a "Read from testnet" hint and its value from `registry.onChain.listed`. The stats test compares it with `/v1/stats registry.onChain.listed` and requires `onChain` to be present. An edit by someone else had made that comparison optional; it is strict again.
- New: `"Listed on chain" equals /v1/stats registry.onChain.listed`. It requires `onChain.exact` true and polls until the hero number and the API agree exactly (the attestor can list more between reads).
- New: `/check for a registry-listed destination`. The destination is confirmed listed by an independent `is_listed` simulation. The backend response must have verdict BLOCK, `signals.listedSource` "registry" and `signals.registry` {checked: true, listed: true}. The page must show the BLOCK heading and "Confirmed poisoner, listed on chain", and the verdict card must have `.ring-pulse` whose `::after` runs the `ring-in` animation with a 2px border in the block (red) theme color.
- The WARN test already re-checks its pair against the backend right before use, so a detected poisoner that the registry now lists (WARN becomes BLOCK) is replaced, not asserted wrongly.

Previous suite (45 tests, before phase 1 and 2 were added): 45 passed on warm dev and 45 passed on the production build, no retries.

Earlier still, on a dev server that other agents kept editing and restarting, before the backend fix: 41 passed, 1 flaky, 1 skipped; and 40 passed, 2 flaky, 1 failed. The flakes were backend timeouts and the cold-dev error below; the failure was a too-strict reduced-motion test, fixed by allowing opacity-only transitions up to 1.5 s.

### Cold dev server

The hydration and "Invalid hook call" errors on / come only from a cold `vite dev`. With `node_modules/.vite` removed and no warm-up (`E2E_NO_WARMUP=1`), the console test failed on / (8 of 9 routes passed). The vite log shows late dependency discovery: "new dependencies optimized: @tanstack/router-core/ssr/client, @tanstack/router-core", then "@tanstack/history, tiny-warning, tiny-invariant, seroval", each followed by "optimized dependencies changed. reloading". The page that loads during this gets two React copies (`chunk-APAI5QCZ.js?v=14b13068` and `react-dom_client.js?v=5267d34a`), which gives "TypeError: Cannot read properties of null (reading 'useState') at PoisonDemo"; an earlier cold run showed it as a `<head>` hydration mismatch instead. Neither happened on a warm dev server or on the production build. The suite now warms the server in global setup. Product fix proposed to web-ui: `optimizeDeps.include` for those packages in `web/vite.config.ts`, so a judge's first `bun dev` load is clean.

| Feature | How it was verified | Result | Evidence |
|:-|:-|:-|:-|
| Landing live stats | Hero "Events indexed", "Poisoners tracked", "Listed on registry" read from the RollNumber screen-reader text and compared with GET /v1/stats (tolerance 2% or 500) | Pass | shots/e2e/landing-hero-1440.png |
| Landing poisoning demo | Reads the two addresses in the demo, asserts first 4 and last 4 match, differ in the middle, and that /v1/poisoners/{poisoner} has an event imitating the shown address; payment and dust links go to stellar.expert public tx | Pass | shots/e2e/landing-poison-demo.png |
| Mega menus | Hover opens Product, Developers, Live (aria-expanded); keyboard Enter then Escape closes and returns focus; scroll closes; pointer leaving closes; hover then Escape closes (WCAG 1.4.13); every card href is a route or https | Pass | shots/e2e/header-mega-live.png |
| Theme per section | html[data-theme] is light at top, dark at the "How poisoning works" panel, accent at the footer CTA, light again at top | Pass | shots/e2e/landing-dark-section.png |
| Console clean | 9 routes loaded, scrolled to the bottom, waited; fails on any console error, page error or HTTP 4xx/5xx response | Pass on warm dev and production; fails on / only on a cold dev server (see above) | |
| /check BLOCK | Listed poisoner from its target: verdict heading, KNOWN_POISONER and LOOKALIKE reasons, lookalike card with both addresses, registry card "Listed as a poisoner" agreeing with the independent simulation, registry link to the deployed id, evidence links equal to the event's real and dust tx hashes, rel noopener | Pass | shots/e2e/check-block-1440.png |
| /check GO | Target plus its real counterparty: KNOWN_COUNTERPARTY, registry "Not listed" | Pass | shots/e2e/check-go-1440.png |
| /check WARN | Detected, unconfirmed poisoner: DETECTED_UNCONFIRMED, "Detected, not confirmed", radar link to the address | Pass | shots/e2e/check-warn-1440.png |
| /check auto-run | /check?sender=&destination= fills the form and shows the BLOCK verdict without a click | Pass | |
| /check active sender | Pinned heavy-history wallet: BLOCK (KNOWN_POISONER, LOOKALIKE, registry "Listed as a poisoner") and GO (KNOWN_COUNTERPARTY) each within 20 s | Pass: BLOCK rendered 1.8 s after "Run check" on warm dev, 0.09 s on production | |
| /check invalid input | Bad strings and a bad checksum mark both fields aria-invalid with alerts, and no server function POST is sent | Pass | |
| /radar stats | "Events in 24 hours" equals /v1/stats events.last24h within tolerance | Pass | |
| /radar events pagination | 20 rows, Load more gives 40, the first 20 rows (keyed by tx link) unchanged, new rows distinct | Pass | shots/e2e/radar-events-1440.png |
| /radar tabs | Campaigns tab shows the first campaign id from /v1/campaigns; Poisoners tab shows 20 poisoner links; URL carries tab= | Pass | |
| /radar/poisoner/$address | Real listed poisoner renders its address and listed status | Pass | shots/e2e/radar-poisoner-1440.png |
| /radar/campaign/$id | Real campaign id renders | Pass | shots/e2e/radar-campaign-1440.png |
| Unknown poisoner | A valid but unknown address shows a not found state, no crash | Pass | |
| /protect targets | "A listed poisoner" radio enabled with an address the independent simulation confirms listed; "A safe account" shows roles.admin, which is not listed | Pass | shots/e2e/protect-1440.png |
| /protect contract links | Registry and policy ids from deployments/testnet.json shown, "View on Stellar Expert" links point to both testnet contract pages | Pass | |
| 390 px, no horizontal overflow | 7 routes (landing, check with result, radar events and campaigns, poisoner, campaign, protect): documentElement scrollWidth equals clientWidth and no element pokes out unless clipped by an overflow container; mobile menu opens and closes | Pass | shots/e2e/*-390.png |
| Reduced motion, every route | 9 routes (landing, empty /check, /check with a result, radar events, campaigns and poisoners tabs, poisoner, campaign, protect) with prefers-reduced-motion: every h1, h2, h3 and p in main is visible once scrolled to the viewport middle, and there are no console errors | Pass on the latest runs; earlier a Layers hydration mismatch under reduced motion was reported (open issue 9) | shots/e2e/*-reduced-1440.png |
| Landing loss claims | Read at test time from `evidence/census/full/results.json` and `evidence/datalake/verified.json`: total XLM (96,512.74), "Losses verified, 43 of 43 operations", "41 losses from 31 wallets" (31 = distinct senders in `losses`), "28 of 41" suffix-only (byTier suffix events), "would have caught 13" (byTier STRONG events). Also asserts verified.json covers every census op (43 claims, 43 verified, 0 failed) with the same XLM total. Nothing hardcoded | Pass | |
| /protect Stellar Registry cards | For each `stellarRegistry.contracts` entry in deployments/testnet.json: the name links to `https://testnet.rgstry.xyz/contracts/<name>`, the same card shows that entry's contract id and the matching `stellar registry fetch-contract-id` resolve command for testnet, the copy button puts exactly that command on the clipboard (read back with clipboard permission), and the stellar CLI resolves the name on testnet to the same id | Pass (both names resolved on chain) | |
| Keyboard: nav | Tab from the top: skip link focused and visible; Tab to Live, then Tab reaches the header CTA (h1 not focusable), Shift+Tab back; Enter opens Live, Tab reaches its first card ("Radar feed"), Shift+Tab returns to the trigger, Tab to "Check an address", Enter navigates to /check | Pass (9 of 9 at 0 retries); failed before web-ui's fix for issue 10 | |
| Keyboard: /check | Tab to the sender field, type, Tab to the recipient, type, Enter submits, BLOCK verdict shown; Run check reachable by Tab with a visible focus style | Pass (flaky once, same cause) | |
| Keyboard: /radar | Tab to the Campaigns tab, Enter selects it (URL and aria-selected), the same for Poisoners, then Tab to the first poisoner and Enter opens its page | Pass | |
| threat() on /check and the poisoner page | The test simulates `threat(addr)` on the testnet registry itself (`e2e/real.ts` view) and compares: "Listed until" shows `ledger <expires>`, "First seen" shows `ledger <first_seen>`, last seen and variant present. Runs for the BLOCK destination on /check and for a listed poisoner's radar page | Pass | |
| /radar "On chain now" feed | Takes the first row's tx link, checks it is the testnet stellar.expert URL, then on RPC: `getTransaction` is SUCCESS, its ledger equals the row's "ledger N", and the count of registry `reported` events in that tx (getEvents filtered by contract, topic and tx hash) equals the row's "Listed N addresses" | Pass | |
| /protect live contract settings | Simulates `upgrade_delay` and `registry` on the policy and `is_paused`, `delay` and `attestor` on the registry, then compares with the "Live contract settings" rows (delays, paused, links to the registry contract and the attestor account); also asserts the policy reads the deployed registry and the attestor equals `roles.attestor` | Pass | |
| Route transitions | With and without reduced motion: header CTA, then Live menu to Radar feed, then Product menu to Wallet guard, then back, back, forward. After each: URL, exactly one visible h1 with the right text, the focused element still in the document, no horizontal overflow sampled every frame for 800 ms during the transition, form still interactive afterwards, no console errors | Pass on both latest runs | |
| Scroll-linked motion | Landing scrolled top to bottom in 120 px steps, overflow sampled at each step, hero visible again after scrolling back, no console errors (with and without reduced motion) | Pass | |
| Verdict entrance | Covered by the /check BLOCK, GO, WARN and active-sender tests, which wait for the verdict heading to be visible after its entrance | Pass | |

## /v1/check latency, before and after the backend fix

Same requests (`curl -X POST 127.0.0.1:3702/v1/check`), sender GBMQPBNAK76JE3WL2XIPJWLLRRF2GTHV6EZAFUHYVYULC26IHMO2OB4C:

| Destination | Verdict | Before (Dec 24 02:3x) | After (Dec 24 04:2x, 3 runs) |
|:-|:-|:-|:-|
| GBFF6YDVPIRSA2QLCY3YYJUPJBMUVBXJRYPM7TL2ZKLPJKOJTUSBAQ63 (listed) | BLOCK | 102.9 s, 89.5 s | 1.48 s, 0.46 s, 1.53 s |
| GBFFSKBDGVK5XURFLJIJAKJAWG2NNN3SW7NWAXBP2IZLJN4QOEPEAQ63 (real counterparty) | GO | 44.5 s | 2.32 s, 0.19 s, 0.07 s |

The backend agent found the cause was event-loop stalls, not the queries. Same verdicts and reason codes before and after. In the browser, BLOCK now renders 1.8 s after the click on warm dev and 0.09 s on the production build.

## Wallet guard on testnet (node-level, 2 tests)

Path exercised: `web/e2e/wallet-guard.int.test.ts` calls the real, unmodified `sendPayment` exported by `web/src/lib/wallet.client.ts`. Its first call (invalid input on purpose) runs the module's own `init()`, which wraps every module from the kit's real `defaultModules()` with `withDoppel` and calls `StellarWalletsKit.init` on testnet, the same list the browser gets. The test then selects Hana with `StellarWalletsKit.setWallet('hana')`, and every later `sendPayment` builds the payment with Horizon, goes through `StellarWalletsKit.signTransaction` into the Doppel-wrapped Hana module, and submits through Horizon. The `initWith` seam web-data mentioned is not in the file (grep finds no `initWith` in web/src), and it isn't needed, because this path also covers `init()`. In short: with the real Stellar Wallets Kit and its Hana module wrapped by `withDoppel` from `@doppel/swk`, real Horizon history and the real testnet registry. The only stand-in is Hana's extension transport (`window.hanaWallet.stellar`), which signs with a random key funded by friendbot at runtime (no secret is read from or written to the repo). This follows the pattern in `packages/swk/test/withDoppel.test.ts`.

| Case | Result | Evidence |
|:-|:-|:-|
| Registry-listed poisoner (picked from /v1/poisoners and confirmed by simulation) | `status: 'blocked'`, a BLOCK reason, zero signer calls | |
| Safe recipient (roles.admin), 1 XLM, memo "doppel e2e" | `status: 'submitted'`, verdict GO, one signer call, Horizon shows the tx successful from the funded key | testnet tx d20b3ada546b7a5922ee6af4c78c48ef8b67352531b2833b65808fe6e510b8cf (latest), 5ba790f5d3718c9bd8cfe862db276d11af4be9ffb889a5d3766a9292ee96d0d1, bb1a2ef548098d82b28e5b3715d59e2c785caae4224bf4e903412d6287a95597 |

2 pass, 0 fail (run seven times; latest tx 65261ebc77238c5172f6a4172eec41233c22a79c14361816f76c4d7e3a55e642).

## Full-stack regression

Root `bun run test` (now `scripts/test-all.ts`, which runs every workspace suite and reports N of 7), Dec 24 17:3x, without TEST_DATABASE_URL: **7/7 suites passed**. check 119, swk 40 (1 skip), agent 13 (2 skip), cli 16 (5 skip), backend 162 (32 skip), demo 38, verify-losses 23 (1 skip), all 0 fail. Backend grew from 150 to 162 with the registry-aware check.

Earlier full regression, run serially with `nice -n 10`, backend tests without TEST_DATABASE_URL. Run twice with the same counts: 02:22 to 02:31, and again 05:09 to 05:13 after the backend latency fix and the web-ui changes.

| Suite | Command | Pass | Fail | Skip |
|:-|:-|:-|:-|:-|
| contracts | `cargo test` in contracts/ | 132 | 0 | 0 |
| @doppel/check | `bun test` | 119 | 0 | 0 |
| @doppel/swk | `bun test` | 40 | 0 | 1 (DOPPEL_LIVE) |
| @doppel/agent | `bun test` | 13 | 0 | 2 (DOPPEL_LIVE) |
| stellar-doppel (cli) | `bun test` | 16 | 0 | 5 (DOPPEL_LIVE) |
| @doppel/backend | `bun test` (package script, 30 s timeout) | 150 | 0 | 31 (TEST_DATABASE_URL, RUN_TESTNET_TESTS) |
| @doppel/demo | `bun test` | 38 | 0 | 0 |
| @doppel/verify-losses | `bun test` | 23 | 0 | 1 (DATALAKE_LIVE) |
| proofs re-verification | `bun run verify` (read-only) | 37 txs, 10 contracts, 3 events, 2 entries | 0 mismatches | 0 fallbacks |
| root lint | `bun run lint` | clean | | |
| root typecheck | `bun run typecheck` (7 packages) | clean | | |
| web unit | vitest in web/ | 33 (46 in the final round) | 0 | 0 |
| web lint (src, e2e) | `bunx eslint src e2e playwright.config.ts` | 0 errors, 8 warnings | | |
| web typecheck | tsc noEmit in web/ (includes e2e) | clean | | |
| web production build | `bun run build` | ok | | |

Opt-in live testnet suites, also run (friendbot keys only, no project keys):

| Suite | Command | Pass | Fail |
|:-|:-|:-|:-|
| @doppel/swk live | `DOPPEL_LIVE=1 bun test` | 41 | 0 |
| @doppel/agent live (x402, MPP on testnet) | `DOPPEL_LIVE=1 bun test` | 15 | 0 |
| stellar-doppel live (compiled plugin, stellar 30.1.0) | `DOPPEL_LIVE=1 bun test` | 19 | 0 |

The first live attempt of swk and cli each failed one test with ECONNRESET to 127.0.0.1:3702 while the backend container was being replaced by another agent (doppler-backend-1 exited 137, `doppel-exp` took the port); both passed on rerun. Not run on purpose: backend `RUN_TESTNET_TESTS` (it writes a report to the live registry with the attestor key), backend DB suite (needs a separate test database), the spending `bun run demo`.

## Open issues

| # | Issue | Severity | Owner | Status |
|:-|:-|:-|:-|:-|
| 1 | POST /v1/check took 44 to 103 s for an active sender, past the web's 20 s timeout. | High | backend | Fixed (event-loop stalls); now 0.07 to 2.3 s, covered by the pinned active-sender tests |
| 2 | On a cold `vite dev`, the first load of / could get two React copies (late dependency optimizing). | Medium | web-ui | Fixed (`optimizeDeps` in vite.config.ts); the cold-dev check passes |
| 3 | Reduced motion: the "Where Doppel runs" card row starts stacked with cards at opacity 0 and needs the deal spring to show them (MotionConfig only skips transforms). Content appears within about a second. | Low | web-ui | Fixed (cards render in place at opacity 1 under reduced motion); reduced-motion tests pass |
| 4 | Layers sticky headline still fades and blurs on scroll under reduced motion. | Low | web-ui | Reported |
| 5 | `bun lint` in web/ reports 22 errors, all from `.output/` build artifacts and the two config files; source is clean. Needs an ignores entry. | Low | web-ui | Fixed (bare eslint in web/ now 0 errors, 7 warnings) |
| 6 | When the server function is unreachable, /check shows the raw "Failed to fetch" in the error card. | Low | web-data | Fixed: every transport failure maps to the typed UNAVAILABLE message; `src/lib/result.test.ts` asserts the raw text never shows (3 of 3 pass) |
| 7 | Poisoner detail GET /v1/poisoners/:address sometimes takes over 15 s under load (seen while scanning 60 events). | Medium | backend | Fixed with the backend event-loop fix. Re-measured Dec 24 15:53 with curl (load average 2.3): the heaviest address in the first 100 (GAUARSA42RVRSJFA5LXOV5CH73IAANJEQ3NJA2HQADEWNTGSOUZSPNJU, 10,066 hits) took 48 ms on first request and 8 to 12 ms after; a listed poisoner 7 to 12 ms; three never-requested addresses 5 to 10 ms. web-data measured 30 to 100 ms warm and 0.55 s cold worst case |
| 8 | Fixed by web-ui. Keyboard: on /, Tab past the Live trigger (menu closed or opened with Enter) moves focus to the hero h1 (tabindex -1) instead of the header CTA or the first menu card. Started when RouteFocus (focus h1 after client navigation) landed; no navigation happens here. Fails on warm dev and production. | Medium | web-ui | Fixed (RouteFocus acts only on a committed path change); asserted |
| 9 | Under prefers-reduced-motion, / logged a hydration attribute mismatch: the Layers sticky headline's server style has `transform: none` and the client's does not. Reproduced 3 of 3 times at 13:2x; not seen in the 14:xx runs, so it was probably fixed with the other Layers edits. | Low | web-ui | Reported, not reproducing now |
| 10 | Keyboard: open Live with Enter and press Tab within about 200 ms. Focus lands on "Wallet guard", a card of the Product list that AnimatePresence is still animating out, because the trigger's Tab handler takes the first `#mega a`. Shift+Tab then goes to the Product trigger. Fails 3 of 3; waiting 400 ms works. | Medium | web-ui | Fixed (lists carry data-menu, the trigger queries its own list); 9 of 9 keyboard runs pass |

Fixed during the run by web-ui after reports: dev 404 (plugin order in vite.config.ts) for `/@tanstack-start/styles.css` on every page (console error), and the hover-opened mega menu not closing on Escape unless focus was in the header.

## Files added

- `web/playwright.config.ts` (E2E_PORT, E2E_OUT), `web/e2e/{global-setup,real,fixtures}.ts`, `web/e2e/{landing,check,radar,protect,responsive,console,claims,keyboard,onchain,navigation}.spec.ts`, `web/e2e/wallet-guard.int.test.ts`, `web/e2e/bun-test.d.ts`
- `web/package.json`: `@playwright/test` dev dependency, scripts `test:e2e` and `test:wallet`
- `web/.gitignore`: Playwright output and `e2e/.cache`
- Screenshots: kept with the private design notes, not published; current screenshots are in [`screenshots/`](screenshots)
No product source under `web/src` was edited.
