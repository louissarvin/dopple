# Doppel: manual test and demo video (3:00)

Everything that writes runs on Stellar testnet. Mainnet is only read: the indexer watches public mainnet payments for poisoning, and nothing here signs a mainnet transaction. Testnet XLM comes from friendbot and has no value. Every value below was seen on 2026-12-24 between 08:15 and 09:31 UTC. Live counters move, so say what your screen says.

Doppel is an address-poisoning firewall for Stellar. It watches mainnet for lookalike dust, lists confirmed poisoners in an on-chain registry, and ships an OpenZeppelin smart-account policy that makes the wallet itself refuse a lookalike or a listed address. The same check runs before signing in classic wallets, in agents and in the Stellar CLI.

| What | Where |
|:-|:-|
| Web | Hosted: https://doppel-stellar.vercel.app (API https://doppel-stellar-api.vercel.app); use it in place of localhost below. Locally: http://localhost:3200 (`bun run dev`), or http://localhost:3201 with `WEB_PORT=3201 bun run dev` if 3200 is taken |
| API | Hosted: https://doppel-stellar-api.vercel.app. Locally: http://127.0.0.1:3702 (`docker compose up -d`) |
| Policy (OZ smart-account policy) | [`CCK74XVRU4D6YKSYXQW4ZP7MEKPUUQCOM53AVPIJOF3HJ2LKPKH3A5YF`](https://stellar.expert/explorer/testnet/contract/CCK74XVRU4D6YKSYXQW4ZP7MEKPUUQCOM53AVPIJOF3HJ2LKPKH3A5YF), Stellar Registry name `unverified/doppel-policy` |
| Threat registry | [`CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE`](https://stellar.expert/explorer/testnet/contract/CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE), Stellar Registry name `unverified/doppel-registry` |
| Roles | Admin of both contracts [`GCPMPPLQ...SLFH`](https://stellar.expert/explorer/testnet/account/GCPMPPLQ7SMWCMAFIGTHBCNLM2RWXXBQDY6EVKFORKLKSVHJIJKRSLFH) (also the "safe account" in the demos). Attestor [`GD4CLERV...FVRA`](https://stellar.expert/explorer/testnet/account/GD4CLERVAN7NS2ITNXTBXBHBDOHRN7NHWJIO5OTJAJ4D5ZAZJXHZFVRA), the only key that lists poisoners |
| Example poisoner (mainnet) | `GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI`, imitating `GDEHTVGUPAE6LF2YCREICCI7QIF6MYOYXJELTAZZILFHZS3V3VRUGKNI`, which victim `GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4` really paid. Listed until testnet ledger 6,933,413 (about 2027-01-23) |
| On-chain proofs | [`proofs/README.md`](../proofs/README.md): 10 proofs, 37 testnet transactions |

## Part 1. Test it by hand

There are six roles. The registry contract is what they share.

| Role | Wallet or key | What they do | Where |
|:-|:-|:-|:-|
| Visitor | None | Read live poisoning data, check an address, open a poisoner, read the live contract settings | `/`, `/check`, `/radar`, `/radar/poisoner/<address>`, `/protect` |
| Wallet user | Albedo (no install), or xBull, or Varial with its extension, on testnet | Tries to pay a listed poisoner and a safe account through the Doppel-wrapped wallet | `/protect`, step 1 to 3 |
| Passkey user | A passkey on this device (Touch ID or similar) | Creates a smart account with the Doppel policy, then pays from it | `/protect`, "Or use a passkey smart account" |
| Developer | None | Gates a transfer on the CLI exit code, calls the library, wraps a wallet module or an agent | terminal |
| Verifier | None | Reads the registry with the Stellar CLI, re-proves the losses and the proofs, compares wasm hashes | terminal |
| Operator | The attestor key (ours) | Runs the worker that lists poisoners | `docker compose logs worker` |

Start the stack once (see [AGENTS.md](../AGENTS.md)): `cp .env.example .env`, set `POSTGRES_PASSWORD`, `docker compose up -d --build`, then `bun install` and `cd web && bun dev`.

### Visitor: no wallet (3 minutes)

1. Open `/`. See "The address looked right. It wasn't." and three live counters under it. On 2026-12-24 at 09:24 UTC: **106,560** Events indexed, **25,241** Poisoners tracked, **25,147** Listed on registry, with "Last lookalike seen 45 sec. ago."
2. Scroll to **Your own history becomes the weapon.** See a real event from the feed as a wallet history: "Sent to" one address, then "Received 0.001 XLM, 20 s later" from an address with the same first 4 and last 4 characters (that run: `GD73WZBV...GZ7M` and `GD737XHX...GZ7M`).
3. Scroll to **Not a demo dataset. This is what the indexer sees.** See **96,512.74 XLM** "Losses verified, 43 of 43 operations", "41 losses from 31 wallets", and **28 of 41** "Losses went to suffix-only lookalikes. A rule that needs both ends to match would have caught 13". Under **The last 24 hours**: 15,810 events, all "First and last 4 match".
4. Open `/check?sender=GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4&destination=GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI`. The check runs on arrival. See **BLOCK** and "Do not send to this address" with four reasons: `KNOWN_POISONER`, `LOOKALIKE` ("GDEH...GKNI imitates past counterparty GDEH...GKNI (first 4, last 4 chars match)"), `DUSTED_SENDER`, `DESTINATION_MISSING`. Below: **The lookalike match** with the two addresses and the matching characters highlighted, and **On-chain registry**: "Listed as a poisoner", listed until ledger 6,933,413, variant "Strong lookalike (first 4 and last 4 match)".
5. Change the recipient to `GDEHTVGUPAE6LF2YCREICCI7QIF6MYOYXJELTAZZILFHZS3V3VRUGKNI` and click **Run check**. See **GO**, "No lookalike or known threat found", `KNOWN_COUNTERPARTY`, and **On-chain registry**: "Not listed".
6. Open `/radar`. See "Every lookalike, as it lands.", the 24-hour counters (15,810 events, 5,378 active poisoners, 6,954 wallets targeted) and **On chain now**: the attestor's `report` transactions on the testnet registry, for example "Listed 4 addresses Strong lookalike (first 4 and last 4 match)", ledger 6,416,074, each linking to stellar.expert. Below it, the live event list, each row "imitates" a twin.
7. Open `/radar/poisoner/GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI`. See "Listed on the registry", **Hits** 10, **Funded by** and **Merged into** `GCWB…XDJL` (one of the six known rings), **Registry** read from testnet with the report transaction `87d965…b06ae5`, and **Recent events** pairing "This address" with "Looks the same as" `GDEHTVGU...GKNI`.
8. Open `/protect` and scroll to **Live contract settings** ("Read from testnet now"). See Policy upgrade delay 17,280 ledgers, Registry paused No, Registry delay 17,280 ledgers, Registry attestor `GD4CL…ZFVRA`, and an example wallet's policy params "registry on, suffix rule on, strict off, all signers off".
9. From a terminal, with no keys:

   ```bash
   curl -s -X POST http://127.0.0.1:3702/v1/check -H 'content-type: application/json' \
     -d '{"sender":"GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4","destination":"GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI"}' \
     | jq -c '.data | {verdict, reasons: [.reasons[].code]}'
   ```

   See `{"verdict":"BLOCK","reasons":["KNOWN_POISONER","LOOKALIKE","DUSTED_SENDER","DESTINATION_MISSING"]}`. This works on a fresh instance too: `/v1/check` reads the canonical registry's `is_listed`, so `signals.listedSource` is `"registry"`. If testnet RPC is unreachable it falls back to local data (`signals.registry.checked: false`).

### Wallet user: the wallet guard (3 minutes, testnet XLM only)

The page wraps every Stellar Wallets Kit module with `withDoppel`. **Connect wallet** opens the kit's list. On 2026-12-24 it offered **Albedo**, **xBull** and **GHOSTSIG** with no install, and **Varial** and **Fordefi** with an **Install** button. Albedo is the easiest by hand: it runs in a popup at albedo.link, asks you to create an Albedo account in the browser, and then shows "[your origin] requested your Stellar account public key".

1. Open `/protect`, click **Connect wallet**, choose **Albedo**, create or pick an account and confirm. The address shows in step 1.
2. Click **Fund from faucet** (friendbot gives the account testnet XLM).
3. Under **Pick who to pay**, keep **A listed poisoner** (it is read live from the registry; on 2026-12-24 it was `GD737XHX...GZ7M`). Keep the amount and click **Send**.
   See **BLOCK**, **Blocked before signing**, "The wallet was never asked to sign, so no transaction left your browser.", the recipient, "Imitates ..." and the reasons. Albedo never opens.
4. Pick **A safe account** (`GCPMPPLQ...SLFH`), click **Send** and confirm in Albedo. See **GO**, "The recipient passed every check, so the wallet signed and the payment landed on testnet." and **View the transaction**.

What was run on 2026-12-24 at 09:27 UTC: `cd web && bun run test:wallet`, which drives the page's own `sendPayment` through the real kit with every module wrapped, using the Hana module with a friendbot-funded key in place of the extension. 2 pass: the listed poisoner `GA4UOCGW...JDHV` was blocked with zero signer calls, and the safe 1 XLM payment landed as [`cd8286c9...`](https://stellar.expert/explorer/testnet/tx/cd8286c9998e1a79927a38ed4d49829e62eab38c9132e121cbb98c4fc0990283) (ledger 6,416,160). The team's final E2E round also passed 2 of 2; its latest safe payment is [`65261ebc...`](https://stellar.expert/explorer/testnet/tx/65261ebc77238c5172f6a4172eec41233c22a79c14361816f76c4d7e3a55e642). The Albedo clicks above were walked up to the account prompt; signing with a real Albedo account was not done in this session.

### Passkey user: a smart account that says no (2 minutes, fees paid by our relay)

Needs the backend relay with an OZ Channels testnet key (see [AGENTS.md](../AGENTS.md#optional-the-passkey-smart-account-test)) and a page origin the relay allows (`http://localhost:3200` or `3201`).

1. On `/protect`, scroll to **Or use a passkey smart account** and click **Create a passkey wallet**. Approve the passkey prompt. The button reads **Creating the wallet** while the relay deploys an OZ smart account with the OpenZeppelin threshold policy and the Doppel policy on its default rule. Then a link to the new contract appears.
2. Under **Pay 1 testnet XLM to**, choose **A listed poisoner** and click **Pay with passkey** (it reads **Waiting for the passkey**). See an alert: **Refused by the Doppel policy: KnownPoisoner (#3903)**, "Blocked: this address is listed as an address poisoner." and "The wallet contract refused the payment while checking its authorization. Nothing was sent." The refusal comes from the policy contract during authorization, so the payment is never submitted and has no transaction.
3. Choose **A safe account** and click **Pay with passkey**. See **The contract allowed it.** and "Confirmed on testnet:" with a transaction link.

What was run on 2026-12-24 at 09:28 UTC: `cd web && E2E_PASSKEY=1 bun run test:passkey` (real Chrome, virtual WebAuthn authenticator, live testnet through the relay). 1 passed in 53.9 s. It created smart account [`CDDXTU5K...M2EG`](https://stellar.expert/explorer/testnet/contract/CDDXTU5KPX3FWMQYLU2EZQUVISEDW6KHANRRF4INY5IAY5XGOFRAM2EG); the policy's `params(wallet, 0)` returns `suffix_rule: true, use_registry: true`. The poisoner payment was refused with `#3903` and never submitted. The safe payment landed as [`b12e36d9...`](https://stellar.expert/explorer/testnet/tx/b12e36d921300d80ac34caaf145e63466dca3cd7c26f3bb82c44714385199acb) (ledger 6,416,176, 1 XLM from the smart account to `GCPMPPLQ...SLFH`). An earlier run by its author gave the same result: wallet `CB3FXFZU...OQ3I`, tx `30e5d48d...`.

**On chain, too.** The in-app flow refuses before submitting; to prove the contract enforces it on chain, we submitted one anyway and it failed with KnownPoisoner. A separate run at 09:38 UTC used `web/e2e/failed-proof.ts` once (`E2E_PASSKEY=1 E2E_PASSKEY_PROOF=1`): the passkey signed the authorization in the page and the transaction was submitted without a final simulation. [`d3851c25...`](https://stellar.expert/explorer/testnet/tx/d3851c2577b6feda7766b4fb587a1bac59f4791cce2ff34cc3d306dc5157feae) is FAILED at ledger 6,416,295 with `Error(Contract, #3903)` from policy `CCK74XVR...A5YF`, raised through passkey wallet [`CDP7I7CR...GGRX`](https://stellar.expert/explorer/testnet/contract/CDP7I7CRA2ZQX55VFQ3JYMFJW7JW6H4DWIZJ73U23SPGIAW2CPF5GGRX); that wallet's safe payment [`35ff7602...`](https://stellar.expert/explorer/testnet/tx/35ff7602b3e1027912f17bb6d5a645f237d19076ea6c182def59ae0e60aa078f) succeeded. Open the failed one on stellar.expert to see it.

### Developer: put it in your code (5 minutes)

1. **CLI.** From the repo root (it is not on `PATH` after `bun install`), against the local API:

   ```bash
   bun packages/cli/src/main.ts check GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI \
     --from GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4 \
     --network mainnet --doppel-api http://127.0.0.1:3702; echo "exit $?"
   ```

   See `BLOCK  1 recipient(s) on mainnet`, the four reasons, and `exit 20`. The real address `GDEHTVGU...GKNI` gives `GO` and `exit 0`. WARN is exit 10, and `stellar doppel transfer` refuses it without `--confirm-warn`. Built and put on `PATH` (`cd packages/cli && bun run build && export PATH="$PWD/dist:$PATH"`), the same check runs as `stellar doppel check`.
2. **Library.** In any TypeScript file in the workspace:

   ```ts
   import { compareAddresses, checkRecipient } from '@doppel/check';
   compareAddresses('GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI', 'GDEHTVGUPAE6LF2YCREICCI7QIF6MYOYXJELTAZZILFHZS3V3VRUGKNI');
   ```

   See `{"tier":"STRONG","pre":4,"suf":4,"muxed":false}`. `checkRecipient` with that real address as history gives `BLOCK LOOKALIKE`.
3. **Wallet module.** `StellarWalletsKit.init({ modules: defaultModules().map((m) => withDoppel(m)) })` from `@doppel/swk`. This is exactly what `/protect` does.
4. **An agent that pays.** Give your agent's x402 client the guard, so a swapped `payTo` aborts before anything is signed:

   ```ts
   import { doppelX402 } from '@doppel/agent/x402';
   client.onBeforePaymentCreation(doppelX402({ payer: agentAddress, api: 'http://127.0.0.1:3702' }));
   ```

   Run on 2026-12-24 with the victim as payer: `payTo` = the poisoner returned `{"abort":true,"reason":"doppel DOPPEL_BLOCKED: Doppel blocked this transaction: GDEH...GKNI imitates past counterparty GDEH...GKNI (first 4, last 4 chars match)"}`; `payTo` = the real address went ahead. `doppelMpp` does the same for MPP charges and channels.
5. **Registry name.** `stellar registry fetch-contract-id unverified/doppel-registry --network testnet` prints `CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE` (and `unverified/doppel-policy` prints `CCK74XVR...A5YF`).

### Verifier: trust nothing we say (5 minutes)

Run the `stellar` commands outside the repo, so the CLI does not load the project `.env`. Any funded testnet account works as the source; nothing is signed.

1. Registry reads:

   ```bash
   stellar contract invoke --send=no --network testnet \
     --source-account GCPMPPLQ7SMWCMAFIGTHBCNLM2RWXXBQDY6EVKFORKLKSVHJIJKRSLFH \
     --id CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE \
     -- is_listed --addr GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI
   ```

   See `true`. The real twin `GDEHTVGU...GKNI` gives `false`. `-- threat --addr GDEH7BIL...GKNI` gives `{"expires":6933413,"first_seen":6415013,"last_seen":6415013,"variant":1}`.
2. The losses, from raw mainnet ledgers: `bun run census:verify --census evidence/census/full/results.json --out /tmp/doppel-verify`. With an empty output dir it downloads 43 ledger files from the AWS public data lake (about 2 minutes on 2026-12-24) and ends with `"claims":55,"verified":55,"failed":0`.
3. The proofs: `bun run verify`. It fetches all 37 proof transactions from testnet and ends with `"event":"verify.done","txs":37,"mismatches":[]`.
4. The passkey refusal on chain: open [`d3851c25...`](https://stellar.expert/explorer/testnet/tx/d3851c2577b6feda7766b4fb587a1bac59f4791cce2ff34cc3d306dc5157feae) on stellar.expert, or ask RPC: `curl -s https://soroban-testnet.stellar.org -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getTransaction","params":{"hash":"d3851c2577b6feda7766b4fb587a1bac59f4791cce2ff34cc3d306dc5157feae"}}' | jq -r .result.status` prints `FAILED`. Its diagnostic events decode to `#3903` KnownPoisoner from `CCK74XVR...A5YF` (checked on 2026-12-24 with `decodeDoppelError` from `@doppel/check/errors`).
5. The wasm is this source: `stellar contract fetch --id CCK74XVRU4D6YKSYXQW4ZP7MEKPUUQCOM53AVPIJOF3HJ2LKPKH3A5YF --network testnet -o p.wasm && shasum -a 256 p.wasm` gives `89072c7f...755ad0` (0.2.1, live since the timelocked upgrade on 2026-12-26); the registry gives `efd895ee...3f0ffc`. CI rebuilds both from this commit (`scripts/ci/check-deployed.sh`), and the Soroban Verifier published a source match for each.

### Operator: how poisoners get listed (read only)

This needs the attestor key, which only we hold, so you can read it but not repeat it. The worker indexes mainnet transfer events, matches dust to a recent counterparty, traces the lookalike to its funder, vets it against known services, waits 10 minutes, then the attestor lists due addresses on the registry. Watch it with `docker compose logs -f worker | grep attestor`. On 2026-12-24 at 09:30 UTC:

```
{"worker":"attestor","tx":"9b1261b0...","ledger":6416190,"size":3,"variant":1,"msg":"reported to registry"}
{"worker":"attestor","tx":"4c890c54...","ledger":6416191,"size":1,"variant":9,"msg":"reported to registry"}
{"worker":"attestor","listed":4,"calls":2,"dueBefore":4,"msg":"attestor run"}
```

`variant` 1 is STRONG; 9 is STRONG plus a copied memo. Each `tx` is a `report` call you can open on stellar.expert, and the same transactions appear in **On chain now** on `/radar`.

## Part 2. The demo video (about 3:00)

### What the hackathon asks for

- Stellar Hacks: Full Orbit lists the demo video as **optional**. It sets no length, format or track rules: there is one open track.
- Judging is 100 points: **Working product 30** ("Does it build, run and do what your README says?"), **Innovation 25**, **Market fit 25**, **Code quality 20**. "What actually runs counts for more than what's claimed", and claims judges cannot confirm count as not done.
- Judges are skimming 643+ builds, so aim for **3:00 and never past 3:15**.
- Good practice, not a rule: no sped-up footage, at least 720p, your own voice, and every wait cut out rather than fast-forwarded.

The one complete moment here: **a poisoner's lookalike that the wallet itself refuses, before anything is signed or sent, while the real address goes straight through. Then anyone can check the listing on chain.**

### Links you need

| Tab | Link | Used at |
|:-|:-|:-|
| 1 | `/` | 0:15 |
| 2 | `/check?sender=GAPQ...LBD4&destination=GDEH7BIL...GKNI` (full URL in Part 1, step 4) | 0:40 |
| 3 | `/radar` | 1:05 |
| 4 | `/radar/poisoner/GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI` | 1:15 |
| 5 | `/protect` (Albedo connected and funded) | 1:30 |
| 6 | `/protect`, scrolled to the passkey card (passkey wallet already created) | 1:55 |
| 7 | Terminal, outside the repo, font large | 2:25, 2:40 |
| 8 | https://stellar.expert/explorer/testnet/tx/87d965a9daeb86c5cea5e18c4b2378ba00113cedb664b6811ba30d4c12b06ae5 | 2:45 |
| 9 | https://stellar.expert/explorer/testnet/tx/d3851c2577b6feda7766b4fb587a1bac59f4791cce2ff34cc3d306dc5157feae | 2:50 |

### What the tour covers

| Feature | Where in the video |
|:-|:-|
| The problem: the address looked right, it wasn't | 0:00 |
| Live mainnet poisoning and the verified losses | 0:15 |
| Pre-sign check: BLOCK with reasons, then GO | 0:40 |
| The attestor listing poisoners on chain, a poisoner and its twin | 1:05 |
| Classic wallet guard: blocked before signing, then a real send | 1:30 |
| Passkey smart account: the contract refuses, then a real send | 1:55 |
| Developers: CLI exit code, Stellar Registry name | 2:25 |
| Proof: losses re-proven from raw ledgers, the report tx on stellar.expert | 2:40 |

### Shots

| Tag | On screen | Audio |
|:-|:-|:-|
| **FACE** | You, full frame | Your voice, live |
| **SCREEN + BUBBLE** | The app, with your face in a small round bubble at bottom right | Your voice, live |
| **SCREEN** | The app or terminal only | Voice-over, recorded afterwards in your own voice |

### Before you hit record

- [ ] Browser at 1440x900, zoom 100%, bookmarks bar hidden, notifications off. Keep the bottom right corner clear.
- [ ] `docker compose ps` shows `backend`, `worker` and `postgres` up; `curl -s 127.0.0.1:3702/healthz | jq -c .data.status` reads `"ok"`.
- [ ] Web on http://localhost:3201: run `cd web && WEB_PORT=3201 bun run dev` (3200 is taken by another project on this machine, and the relay only accepts 3200 and 3201). Warm it by opening every tab once.
- [ ] The relay has its Channels key: an empty POST to `/wallet/relay` with `Origin: http://localhost:3201` returns `INVALID_BODY`, not `RELAY_DISABLED`.
- [ ] Tab 2: check the example pair is still listed (`is_listed` returns `true`). After about 2027-01-23 pick a fresh pair from `/radar`.
- [ ] Tab 5: Albedo connected, **Fund from faucet** clicked, balance shown in Albedo.
- [ ] Tab 6: passkey wallet created before recording (it takes about a minute), so the take starts at **Pay with passkey**.
- [ ] Tab 7: terminal at the repo root, and the data-lake cache copied for a 5-second offline verify:
      `mkdir -p /tmp/dv && cp -R evidence/datalake/cache /tmp/dv/`
- [ ] Reload tabs 1 and 3 just before the take so the counters roll.
- [ ] Waits are **cuts**, never sped-up footage.

### The script

Values in brackets come from the screen during the take. Say exactly what the screen says.

#### 0:00 to 0:15 · FACE: the problem

> "Hi, I'm [your name]. On Stellar, poisoners plant a lookalike address in your history and wait for you to copy it. It's already cost thirty-one wallets about ninety-six thousand XLM. Doppel makes the wallet itself refuse that payment."

#### 0:15 to 0:40 · SCREEN + BUBBLE: live, on mainnet

**Tab 1:** `/`
1. **Do:** hold on the hero. **You'll see:** "The address looked right. It wasn't." and the counters roll to [106,560] events indexed, [25,241] poisoners tracked, [25,147] listed on registry.
2. **Do:** scroll to **Your own history becomes the weapon.** **You'll see:** a real payment, then "Received 0.001 XLM, [20] s later" from a near copy.
3. **Do:** scroll to **Not a demo dataset.** **You'll see:** **96,512.74 XLM**, "Losses verified, 43 of 43 operations", **28 of 41** suffix-only.

> "This is live. Our indexer reads every mainnet payment and catches thousands of lookalikes a day. Forty-one real losses, every one re-proven from raw ledger files. And twenty-eight of them only matched the last four characters, which the usual first-and-last-four check misses."

#### 0:40 to 1:05 · SCREEN + BUBBLE: check before you pay

**Tab 2:** `/check?...` (loads and runs)
1. **Do:** rest on the result. **You'll see:** **BLOCK**, "Do not send to this address", `KNOWN_POISONER`, `LOOKALIKE`, `DUSTED_SENDER`, `DESTINATION_MISSING`, and **The lookalike match** with the shared characters highlighted.
2. **Do:** paste the real address `GDEHTVGU...GKNI` into **Recipient**, click **Run check**. **You'll see:** **GO**, `KNOWN_COUNTERPARTY`, "Not listed".

> "This victim really paid the address on the left. Twenty seconds later a lookalike dusted them. Doppel blocks it with four reasons, and the real one goes through."

#### 1:05 to 1:30 · SCREEN: listed on chain

**Tab 3:** `/radar`
1. **Do:** scroll to **On chain now**. **You'll see:** "Listed [4] addresses Strong lookalike (first 4 and last 4 match)", ledger numbers, transaction links.

**Tab 4:** `/radar/poisoner/GDEH7BIL...GKNI`
2. **Do:** rest on the card, then scroll to **Recent events**. **You'll see:** "Listed on the registry", Funded by `GCWB…XDJL`, and "This address" next to "Looks the same as".

> "Confirmed poisoners go into a Soroban registry on testnet, fifty per transaction, and expire after thirty days. Anyone can read it for free. This one was funded by a known ring and listed ten minutes after its first dust."

#### 1:30 to 1:55 · SCREEN + BUBBLE: a normal wallet

**Tab 5:** `/protect`
1. **Do:** keep **A listed poisoner**, click **Send**. **You'll see:** **Blocked before signing**, "The wallet was never asked to sign, so no transaction left your browser."
2. **Do:** pick **A safe account**, **Send**, confirm in Albedo. **You'll see:** **GO** and **View the transaction**.

> "For the wallets people already use, Doppel wraps the Stellar Wallets Kit. The poisoner is stopped before the wallet even opens. A safe payment signs and lands on testnet."

#### 1:55 to 2:25 · SCREEN: the account says no

**Tab 6:** `/protect`, passkey card
1. **Do:** choose **A listed poisoner**, click **Pay with passkey**, touch the sensor. **You'll see:** **Refused by the Doppel policy: KnownPoisoner (#3903)** and "Nothing was sent."
2. **Do:** choose **A safe account**, **Pay with passkey**. **You'll see:** **The contract allowed it.** and "Confirmed on testnet: [hash]".

> "This is a passkey smart account with our OpenZeppelin policy installed, and our relay pays the fees. Now it's the contract that refuses: it checks the recipient while it authorizes, so the payment is never even submitted. Even a hacked front end can't push it through."

#### 2:25 to 2:40 · SCREEN: for developers

**Tab 7:** terminal
1. **Do:** run the `bun packages/cli/src/main.ts check` command from Part 1, then `echo $?`. **You'll see:** `BLOCK  1 recipient(s) on mainnet` and `20`.
2. **Do:** `stellar registry fetch-contract-id unverified/doppel-registry --network testnet`. **You'll see:** `CDT4WYV3...UCOGE`.

> "Scripts and agents get the same rule: a CLI plugin that exits twenty on a block, guards for x402 and MPP, and both contracts published in the Stellar Registry."

#### 2:40 to 2:55 · SCREEN: check it yourself

**Tab 7:** terminal, then **Tab 8** and **Tab 9**
1. **Do:** `bun run census:verify --census evidence/census/full/results.json --out /tmp/dv --offline`. **You'll see:** `"claims":55,"verified":55,"failed":0`.
2. **Do:** switch to Tab 8. **You'll see:** the `report` transaction on stellar.expert.
3. **Do:** switch to Tab 9. **You'll see:** a failed transaction from the passkey wallet, with the contract error #3903.

> "Don't trust us. Every loss is re-checked against Stellar's own ledger files. And the app refuses before it submits, so to prove the contract really enforces it, we submitted one anyway: it failed on chain with KnownPoisoner."

#### 2:55 to 3:05 · FACE: close

> "Doppel: the address looked right, and your wallet still said no. The repo, the proofs and every command are linked below."

### Timing

| Segment | Shot | Length | Ends at |
|:-|:-|:-|:-|
| The problem | FACE | 15s | 0:15 |
| Live, on mainnet | SCREEN + BUBBLE | 25s | 0:40 |
| Check before you pay | SCREEN + BUBBLE | 25s | 1:05 |
| Listed on chain | SCREEN | 25s | 1:30 |
| A normal wallet | SCREEN + BUBBLE | 25s | 1:55 |
| The account says no | SCREEN | 30s | 2:25 |
| For developers | SCREEN | 15s | 2:40 |
| Check it yourself | SCREEN | 15s | 2:55 |
| Close | FACE | 10s | 3:05 |

### What each shot shows the judges

| Criterion | Shot |
|:-|:-|
| Working product (30) | 0:40 (a live mainnet pair blocked), 1:30 and 1:55 (real testnet sends with transaction links), 2:40 (55 of 55 verified) |
| Innovation (25) | 1:55: the refusal is enforced by the account contract, not a warning; 1:05: one registry protects every installed wallet |
| Market fit (25) | 0:15: real losses and thousands of lookalikes a day; 1:30: drops into the wallets people already use |
| Code quality (20) | 2:25: one rule in a CLI, a library and agent guards; 2:40: reproducible verification |
| Honesty | 0:15 "re-proven from raw ledger files"; 1:55 "never even submitted" for the in-app flow, then 2:40 shows the separately submitted failed tx as the on-chain proof; every value is read off the screen |
| SDF idea: passkey with sponsored fees | 1:55: passkey smart account, fees paid by our relay through OZ Channels |
| SDF idea: Stellar Registry publish | 2:25: both contracts resolve by name. They are in the `unverified` namespace without source metadata, so there is no verified-source badge; do not claim one |

### If something goes wrong

| Problem | Fix |
|:-|:-|
| A number differs from the script | Say what the screen says |
| Tab 2 shows GO or "Not listed" for the poisoner | The listing expired (around 2027-01-23), or the registry read failed and the check fell back to local data | Check testnet RPC; after expiry, pick a fresh pair from `/radar` (an event's target and poisoner) |
| The counters show 0 | Scroll the section into view again, or reload |
| **Create a passkey wallet** or **Pay with passkey** errors with "Origin not allowed" | The page is not on localhost 3200 or 3201; the relay only accepts those |
| The relay answers `RELAY_DISABLED` | No `CHANNELS_API_KEY` in the root `.env`; restart `backend` after setting it |
| Albedo shows no funds | Click **Fund from faucet** again and wait for "Funding" to finish |
| `census:verify` takes minutes | You skipped the cache copy; cut the wait, or prepare `/tmp/dv` first |
| `stellar` prints a `dotenv_parent_resolution` warning | You are inside the repo; run it from another directory |

## Part 3. The DoraHacks BUIDL submission

- **Project name:** Doppel
- **Short description (under 140 characters):** An address-poisoning firewall for Stellar: the wallet's own contract refuses lookalike and listed addresses before money moves.
- **Long description:**
  - *Problem.* Poisoners send dust from an address that matches someone you paid, so you copy the wrong one from your history. On Stellar this cost 31 wallets 96,512.74 XLM across 41 losses between 2025-11-13 and 2026-12-23, re-proven from raw ledgers. 28 of the 41 lookalikes matched only the last four characters, which "check the first and last four" misses.
  - *Who it is for.* Wallet users, smart-wallet and classic-wallet builders, agents that pay (x402, MPP), scripts on the Stellar CLI, and services that send withdrawals.
  - *What runs.* A mainnet indexer and detector; a Soroban threat registry on testnet that our attestor fills with confirmed poisoners; an OpenZeppelin smart-account policy that refuses lookalikes (#3902, #3907, #3904) and listed addresses (#3903); a pre-sign check API; a Stellar Wallets Kit guard; x402 and MPP guards; a `stellar doppel` CLI plugin; a passkey smart account through Smart Account Kit with relay-paid fees; and a data-lake loss verifier.
  - *What is honest.* Contracts are on testnet only, with no mainnet deployment. A hosted demo runs on free tiers with no signing key, and its radar trails mainnet by a few hours; the full stack runs locally with one command. The contracts were reviewed by AI only, not professionally audited; the proof-of-concept tests from those reviews are in `contracts/doppel-policy/tests/audit_*.rs`. The 31 victims used classic accounts, so the on-chain policy could not have saved them; the classic-wallet guard could, if wallets adopt it. Live detections so far are all 4+4 matches.
- **Tracks and tags:** single open track. Tags: Soroban, Rust, Payments, AI Agents, Security.
- **Links:** repo ([github.com/louissarvin/dopple](https://github.com/louissarvin/dopple)), demo video ([youtu.be/e1XMO9D48d0](https://youtu.be/e1XMO9D48d0)), README, [AGENTS.md](../AGENTS.md), [proofs](../proofs/README.md).
- **Contract ids:** policy `CCK74XVRU4D6YKSYXQW4ZP7MEKPUUQCOM53AVPIJOF3HJ2LKPKH3A5YF`, registry `CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE` (testnet).
- **Transaction hashes:** suffix lookalike refused `f75c7ce8c75b86b5ed9aa0e91ba8b459917b9ad731ec94cfe1c4dc3cf8571a19` (#3907), listed address refused `0754eea3bc83cb8f4d286bebe0dc061d89ab89bde89fd2585c51f7d0bc0c01ef` (#3903), one upgrade patching three wallets `88f00bc00fa477d4324bc455970d23c2e05a047e974d7a64ff684beb0f53eab3`, registry report of 50 mainnet poisoners `87d965a9daeb86c5cea5e18c4b2378ba00113cedb664b6811ba30d4c12b06ae5`, passkey smart account refusing a listed poisoner on chain `d3851c2577b6feda7766b4fb587a1bac59f4791cce2ff34cc3d306dc5157feae` (FAILED, #3903), passkey smart account safe payment `b12e36d921300d80ac34caaf145e63466dca3cd7c26f3bb82c44714385199acb`.
- **Tests:** 733 passing on 2026-12-28 in a fresh clone (504 TypeScript across 8 of 8 suites, 144 contract, 85 web unit), plus 72 end-to-end Playwright tests (2026-12-27) and 50 on-chain proof transactions re-verified without keys.
