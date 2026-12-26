<div align="center">

<img src="../web/public/brand/doppel-mark.svg" alt="Doppel" width="96" height="96" />

# Doppel contracts

**A Soroban smart-account policy that refuses payments to lookalike addresses, plus the on-chain threat registry it reads.**

`doppel-policy` is an [OpenZeppelin stellar-accounts v0.8](https://github.com/OpenZeppelin/stellar-contracts) policy. Any OZ v0.8 smart account, including Smart Account Kit passkey wallets, installs it with one `add_policy` call next to a signer policy such as OZ simple threshold. From then on the wallet refuses transfers to lookalikes of addresses it paid before, and to destinations listed in `doppel-registry`. It can only block. It never authorizes anything on its own.

`doppel-allowlist` is a second, separate OZ v0.8 policy for agent keys: on a `CallContract(token)` rule it lets the key pay only recipients the owner approved, at most 32 per rule. OZ v0.8.0 ships no recipient allowlist; see [Agent allowlist](#agent-allowlist-doppel-allowlist).

![soroban-sdk](https://img.shields.io/badge/soroban--sdk-30.0.0-111111)
![target](https://img.shields.io/badge/target-wasm32v1--none-111111)
![OZ](https://img.shields.io/badge/OZ%20smart%20accounts-v0.8.0-111111)
![tests](https://img.shields.io/badge/cargo%20test-144%20passing-111111)
![network](https://img.shields.io/badge/network-testnet%20only-111111)

</div>

## Contents

- [How it fits](#how-it-fits)
- [Deployed on testnet](#deployed-on-testnet)
- [Run and test](#run-and-test)
- [Key files](#key-files)
- [Claims and how to check them](#claims-and-how-to-check-them)
- [Crates](#crates)
- [What the code guarantees](#what-the-code-guarantees)
- [`doppel-policy.enforce`](#doppel-policyenforce)
- [Privileged roles](#privileged-roles)
- [Error codes](#error-codes)
- [Variant codes](#variant-codes)
- [Build metadata](#build-metadata)
- [Agent allowlist](#agent-allowlist-doppel-allowlist)
- [Tests (144)](#tests-144)
- [Budget and limits](#budget-and-limits)
- [Fuzzing](#fuzzing-fuzz)
- [Lookalike grinder](#lookalike-grinder-toolsgrind)
- [Known limits](#known-limits)

## How it fits

```mermaid
flowchart LR
  W[OZ smart account v0.8] -->|__check_auth, rule 0| T[OZ simple threshold]
  W -->|__check_auth, rule 0| P[doppel-policy.enforce]
  P -->|is_listed, read only| R[doppel-registry]
  A[Backend attestor] -->|report, 50 per call| R
  ADM[Admin key] -.->|timelocked upgrade, pause, revoke| P
  ADM -.-> R
```

Policies on an OZ rule are ANDed, so with honest code a payment passes only if the threshold policy alone would pass it and Doppel finds nothing wrong. The backend in [`../backend`](../backend/README.md) feeds the registry from mainnet detections. The policy's matching rule is the same one [`../packages/check`](../packages/check/README.md) runs off chain; both test against the shared `packages/check/vectors.json`.

OZ v0.8 crates target soroban-sdk 28, and these contracts need sdk 30 for CAP-84 muxed contract (`W`) addresses. So the three OZ types the policy needs are hand-copied (MIT, from OZ v0.8.0 `packages/accounts/src/smart_account/storage.rs`) into [`doppel-policy/src/oz.rs`](doppel-policy/src/oz.rs#L1), and admin is a stored `Address` plus `require_auth`.

Works with OZ v0.8.0 accounts (the wasm the SAK testnet and mainnet wallets run). Also tested against an account built from OZ stellar-contracts `main` at commit `239b89c` (2026-12-22, sdk 30, includes OZ #1025 and #1039); see `tests/forward_compat.rs`.

> **AI-audited only, no professional audit. Testnet only.** Three AI review rounds found and fixed one critical, one high and several medium issues; each finding's proof of concept is kept as a test in `doppel-policy/tests/audit_*.rs`. The OZ smart-account client kits are unaudited too, as the hackathon resources page notes.

## Deployed on testnet

| Contract | Id | Wasm sha256 | Delay |
|---|---|---|---|
| `doppel-policy` 0.2.1 | [`CCK74XVRU4D6YKSYXQW4ZP7MEKPUUQCOM53AVPIJOF3HJ2LKPKH3A5YF`](https://stellar.expert/explorer/testnet/contract/CCK74XVRU4D6YKSYXQW4ZP7MEKPUUQCOM53AVPIJOF3HJ2LKPKH3A5YF) | `89072c7f...755ad0` | 17,280 ledgers |
| `doppel-registry` 0.2.0 | [`CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE`](https://stellar.expert/explorer/testnet/contract/CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE) | `efd895ee...3f0ffc` | 17,280 ledgers |
| `doppel-allowlist` 0.1.0 | [`CAKHK5I3RBCZKSWZ2GVBGH2Y6KRGO2XDR5623XYIMWAR4BK2D3LDE7D3`](https://stellar.expert/explorer/testnet/contract/CAKHK5I3RBCZKSWZ2GVBGH2Y6KRGO2XDR5623XYIMWAR4BK2D3LDE7D3) | `c6fe550e...454924` | none: no admin, not upgradeable |

Admin of both: `GCPMPPLQ7SMWCMAFIGTHBCNLM2RWXXBQDY6EVKFORKLKSVHJIJKRSLFH`. Attestor: `GD4CLERVAN7NS2ITNXTBXBHBDOHRN7NHWJIO5OTJAJ4D5ZAZJXHZFVRA`. Both are published in the Stellar Registry as `unverified/doppel-policy` and `unverified/doppel-registry`. The allowlist has no admin; it was deployed on 2026-12-25 from a local `stellar contract build` (upload [`ce918a9f`](https://stellar.expert/explorer/testnet/tx/ce918a9f5627cc8d6600301f4c14a752493037d10caa1b0940f5967d0b757a15), deploy [`63656603`](https://stellar.expert/explorer/testnet/tx/636566031200de67fadfa7b33051ef6d8de1d70ed304a7a7dcf2218a51ceec28)). Full record, including the three superseded pairs and why each was replaced: [`../deployments/testnet.json`](../deployments/testnet.json).

**Source-verified.** The [Soroban Verifier](https://sv.blocksmith.co/query) (57Blocks) rebuilt all three deployed wasm files from uploaded source in its pinned environment (Stellar CLI 30.1.0, Rust 1.100.1) and published a byte-for-byte match on 2026-12-25: policy and registry from commit `57267a7`, the allowlist from this directory as of 2026-12-25. Reports and job ids are in `deployments/testnet.json` under `.contracts.*.sourceVerification`. A verdict means the source rebuilds to the deployed bytes; it is not an audit. Stellar Expert still shows no badge.

**Policy upgrade (0.2.0 to 0.2.1), executed 2026-12-26.** Proposed through the policy's own timelock on 2026-12-25 (upload [`c79f8a6d`](https://stellar.expert/explorer/testnet/tx/c79f8a6d1a8e57103b4cf5b28b288d6143c2bfcdc7b697bf6492319d28873812), proposal [`7304d2e7`](https://stellar.expert/explorer/testnet/tx/7304d2e786bf9e1d59f391aba0239f0a5d3f383826aaa149d831bfbf416e0d16), published as `unverified/doppel-policy@0.2.1` in [`c6403810`](https://stellar.expert/explorer/testnet/tx/c64038105c6b9025fb2f362a9daa7fe5aa8a99d40f71307d71efce18a8c9b5ab)). Only `binver` changes. The new wasm `89072c7f...755ad0` was built with `scripts/ci/contracts-build.sh` in the pinned image and records `bldimg`, `bldopt` and `source_repo=github:louissarvin/dopple`, but no `source_sha256` or `source_uri`, because no release archive exists yet. `execute_upgrade` ran at ledger 6,449,467 ([`e5dfb3cc`](https://stellar.expert/explorer/testnet/tx/e5dfb3cc18656bc4b0de2ee2ad63eebd36afb48c385063e40364d13576bef636), event `upgraded`), inside the window 6,449,096 to 6,466,376, and `pending_upgrade` now returns nothing. The policy's id, admin, decoders and every wallet that holds it are unchanged; 0.2.0 was `ac17fb93`. Record: [`../proofs/policy-upgrade.json`](../proofs/policy-upgrade.json).

## Run and test

```bash
cd contracts
stellar contract build   # target/wasm32v1-none/release/doppel_{policy,registry,allowlist}.wasm
cargo test
```

Result on 2026-12-25 (Stellar CLI 30.1.0, rustc 1.100.1):

```
test result: ok. 12 passed; 0 failed   (doppel-allowlist tests/allowlist.rs)
test result: ok. 41 passed; 0 failed   (doppel-policy tests/policy.rs)
test result: ok. 20 passed; 0 failed   (doppel-policy tests/guarantees.rs)
test result: ok. 30 passed; 0 failed   (doppel-registry)
...
passed 144 failed 0 ignored 0          (sum of every "test result" line)
```

`cargo test` works on a fresh clone without building first. The test-only crate `test-wasm` runs `stellar contract build` from its `build.rs` (into `target/test-wasm`), so the policy and allowlist tests load the same optimized wasm that gets deployed. You need `stellar` 30.x on `PATH` and `rustup target add wasm32v1-none`.

Demo "v1" policy without the muxed rule (cargo feature `muxed`, on by default), in its own target dir so it does not overwrite the default artifact:

```bash
CARGO_TARGET_DIR=target/v1 stellar contract build --package doppel-policy --no-default-features
```

## Key files

| What | Where |
|---|---|
| Policy entry points: `install`, `enforce`, owner `allow`/`remember`, timelocked upgrade | [lib.rs#L386](doppel-policy/src/lib.rs#L386), [lib.rs#L366](doppel-policy/src/lib.rs#L366), [lib.rs#L444](doppel-policy/src/lib.rs#L444), [lib.rs#L437](doppel-policy/src/lib.rs#L437), [lib.rs#L473](doppel-policy/src/lib.rs#L473) |
| Install params and fallback defaults | [lib.rs#L43](doppel-policy/src/lib.rs#L43), [lib.rs#L60](doppel-policy/src/lib.rs#L60) |
| Learn floor and delay bounds | [lib.rs#L34](doppel-policy/src/lib.rs#L34), [lib.rs#L36](doppel-policy/src/lib.rs#L36), [lib.rs#L38](doppel-policy/src/lib.rs#L38) |
| Error enum | [lib.rs#L143](doppel-policy/src/lib.rs#L143) |
| Enforce logic: signers, recipient decode, history, registry | [check.rs#L28](doppel-policy/src/check.rs#L28), [check.rs#L74](doppel-policy/src/check.rs#L74), [check.rs#L151](doppel-policy/src/check.rs#L151), [check.rs#L220](doppel-policy/src/check.rs#L220), [check.rs#L234](doppel-policy/src/check.rs#L234), [check.rs#L347](doppel-policy/src/check.rs#L347) |
| Matching rule (STRONG, SUFFIX, fingerprints) | [doppel-match/src/lib.rs#L45](doppel-match/src/lib.rs#L45), [lib.rs#L105](doppel-match/src/lib.rs#L105) |
| Allowlist: `enforce`, `install`, `add_recipient`, `remove_recipient`, error enum | [lib.rs#L114](doppel-allowlist/src/lib.rs#L114), [lib.rs#L146](doppel-allowlist/src/lib.rs#L146), [lib.rs#L193](doppel-allowlist/src/lib.rs#L193), [lib.rs#L214](doppel-allowlist/src/lib.rs#L214), [lib.rs#L51](doppel-allowlist/src/lib.rs#L51) |
| Registry: `report`, `revoke_batch`, `pause`, `is_listed`, `threat` | [lib.rs#L187](doppel-registry/src/lib.rs#L187), [lib.rs#L249](doppel-registry/src/lib.rs#L249), [lib.rs#L271](doppel-registry/src/lib.rs#L271), [lib.rs#L286](doppel-registry/src/lib.rs#L286), [lib.rs#L291](doppel-registry/src/lib.rs#L291) |

## Claims and how to check them

Run the `stellar` commands from a directory without a project `.env`. Any funded testnet account works as `--source-account` for a read; nothing is signed or sent.

| Claim | Check | Result (2026-12-24) |
|---|---|---|
| The deployed wasm is this source | `stellar contract fetch --id CCK74XVR...A5YF --network testnet -o p.wasm && shasum -a 256 p.wasm`, then the same for the registry, and compare with a fresh `stellar contract build` | `89072c7f...` and `efd895ee...` on chain; the registry is a plain clean rebuild, the policy rebuilds with its recorded `bldimg`/`bldopt` (`scripts/ci/check-deployed.sh`) |
| Changes wait a day | `stellar contract invoke --send=no --source-account G... --id CCK74XVR...A5YF --network testnet -- upgrade_delay` | `17280` (registry `delay`: `17280`) |
| The registry is live and not paused | `... --id CDT4WYV3...COGE ... -- is_paused` | `false` |
| A mainnet poisoner is listed | `... -- is_listed --addr GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI` | `true`; its real twin `GDEHTVGU...GKNI` gives `false` |
| Listings expire | `... -- threat --addr GDEH7BIL...GKNI` | `{"expires":6933413,"first_seen":6415013,"last_seen":6415013,"variant":1}` |
| 144 tests pass | `cargo test` | 144 passed, 0 failed (2026-12-25) |
| A full guarded transfer fits mainnet limits | `cargo test -p doppel-policy --test policy mainnet_limits -- --nocapture` | worst case 4,602,476 CPU instructions, 3,924,892 bytes |

The on-chain behavior (each `#39xx` refusal landing as a FAILED testnet transaction) is in [`../proofs`](../proofs/README.md).

## Crates

| Crate | Kind | What it does |
|---|---|---|
| `doppel-match` | `no_std` lib | Lookalike rule shared with `packages/check`. `fp` = first 4 + last 4 strkey chars, `suf` = last 4, plus muxed (`M`/`W`) variants that use `MuxedAddress::to_strkey()`. STRONG = same kind, not equal, shared prefix >= 4 and suffix >= 4. SUFFIX = same kind, not equal, shared suffix >= 4. |
| `doppel-registry` | contract | Threat registry. The attestor `report`s addresses with a lifetime. The admin can `revoke`/`revoke_batch` them, instantly `pause` the whole registry (while paused, nothing is listed), and rotate the attestor or hand over admin after a fixed delay. Entries live in **temporary** storage, so an expired threat can never be auto-restored, and each carries an explicit `expires` ledger because anyone can extend a temporary entry's TTL. The lifetime is clamped to `max_ttl()`, since temporary `extend_ttl` traps above the max. `is_listed` never calls `require_auth`. |
| `doppel-policy` | contract | The OZ policy (`install`, `uninstall`, `enforce`). It refuses to be a rule's only policy, so a signer policy always sits next to it, and policies are ANDed. See "What the code guarantees". |
| `doppel-allowlist` | contract | OZ policy for agent rules: only a `transfer` to an approved recipient passes. See [Agent allowlist](#agent-allowlist-doppel-allowlist). |
| `test-wasm` | test-only lib | Exposes the policy, registry and allowlist wasm built by `stellar contract build` to the tests. |

## What the code guarantees

These hold for the code in this repository. They are tested on the real OZ account and simple-threshold wasm.

1. **Doppel is never the signer authority.** OZ v0.8 skips its own signer check for any rule with policies (OZ `storage.rs:358-364`), so a rule where Doppel were alone would make Doppel's code the only gate.
   - `install` refuses unless the rule lists another policy (`#3910`). OZ passes the rule with Doppel already in `policies`: `add_policy` pushes the id before calling `install` (OZ `storage.rs:1303-1320`), and `add_context_rule` passes every map key (OZ `storage.rs:830-866`).
   - That other policy must run approved signer-policy code (`#3915`). The approval list holds wasm hashes and is seeded with OZ v0.8.0 simple threshold `f72a11de...` and weighted threshold `79b4e299...`; neither contract can be upgraded. The admin changes the list behind the timelock.
   - `enforce` refuses every non-exit context when Doppel is alone.
   - On any rule that holds Doppel, `remove_policy` can remove only Doppel, whichever rule authorizes the call (`#3910`). The owner removes Doppel first to rearrange the rest. For example, on a rule with [threshold, spending limit, Doppel], removing the spending limit means removing Doppel, then the spending limit, then adding Doppel back. Doppel cannot read the target rule from inside `__check_auth`, so it refuses conservatively.
   - Policies are ANDed, so with honest code, [threshold, Doppel] passes only if threshold alone passes. The proptest `doppel_with_threshold_passes_only_if_threshold_alone_passes` checks the pairing.
2. **The owner can always leave, and losing a key never freezes the wallet.**
   - `remove_policy` (of Doppel), `remove_context_rule` and `remove_signer` skip every check except signers.
   - These exits need one rule signer, whatever the params say. The approved signer policy beside Doppel owns the quorum, because policies are ANDed. Only when Doppel is alone does an exit need every rule signer (OZ's own no-policy rule).
   - So a [passkey, backup] wallet that loses the passkey can still remove the lost signer, or remove Doppel, with the backup key alone.
   - Missing install params fall back to defaults instead of failing, so a rule is never bricked.
   - `execute(policy, "uninstall", ..)` is refused (`#3916`), because it would drop the params while the account still lists Doppel.
3. **Privileged changes wait, then expire.** There is no instant upgrade. Code (`propose_upgrade` / `execute_upgrade` / `cancel_upgrade`), decoder entries, the signer-policy list and admin handover (`propose_admin` / `accept_admin` / `cancel_admin`) all apply only from `eta` = proposal ledger + `upgrade_delay`. A proposal still pending after `eta + upgrade_delay` has expired and fails `#3917`. Every proposal is evented with its `eta`.
   - `upgrade_delay` is set in the constructor and cannot change. It must lie between `MIN_DELAY` = 10 (`#3918`) and `MAX_DELAY` = 535,680 ledgers, about 31 days (`#3919`), so a proposal can always execute.
   - It is readable through `upgrade_delay()` and published in `configured`. The canonical deployment uses 17,280 ledgers (about 1 day). Demo deployments use the minimum and say so.
   - **Wallets should read `upgrade_delay()` before installing.** The floor exists only so the demo can run the canonical code; a 10-ledger window is no real exit.

Honest Doppel code never authorizes on its own and never leaves a rule without a second policy. Once a malicious version clears `upgrade_delay`, wallets that stayed installed can be frozen, and any rule where Doppel is alone or paired with a policy that does not check signers can be drained. Installing only next to approved signer policies, and refusing removals that would leave Doppel alone, keeps honest wallets out of the second case. The delay gives owners time to leave before any code change lands.

## `doppel-policy.enforce`

1. **Signers.** Doppel requires at least one authenticated signer, and otherwise leaves the quorum to the signer policy beside it.
   - `require_all_signers` is an opt-in, default false. With it, payments need every rule signer, which turns backup signers off for payments. Exits and `remove_signer` still need only one.
   - **`require_all_signers` is a payment-time convenience, not a security boundary.** It means "every signer" only when the signer policy's threshold equals the number of signers. With a lower threshold, one signer can remove the others through `remove_signer` (an exit, gated only by the threshold) and then pay alone as "every signer" (R3-1, `rereview3_single_signer_escapes_require_all_signers_via_remove_signer_open`).
   - Owners who want all signers on every action should set the threshold policy to n. OZ then enforces n-of-n on everything, including `remove_signer` and exits.
   - Otherwise `#3901`.
2. **Recipient.**
   - Built-in names, on any contract: `transfer` and `approve` use arg 1, `transfer_from` uses arg 2, and SAC `mint` and `set_admin` use arg 0.
   - Every built-in recipient the account is asked to authorize is checked, whoever the actor is. That covers a vault the account controls (`vault.transfer(vault, to, ..)` needing the owner's auth), and a CAP-71 parent's context delivered to a delegate. From inside `enforce` those two cases cannot be told apart, so Doppel fails closed and checks both.
   - Only the account's own payments teach history: those where it is `from` (arg 0), or the spender for `transfer_from`.
   - `approve(.., 0, ..)` always passes, so a bad allowance can always be revoked.
   - If the arg in that slot is not an address, it is not a token call and has no recipient (escrow ids, governance votes).
   - Other functions use the decoder table `(contract, fn) -> Arg(i) | NoRecipient`. The admin manages it with `propose_decoder`/`apply_decoder`/`cancel_decoder`, behind the same timelock.
   - With `strict`, a call Doppel cannot decode fails `#3913`. That covers an unknown function, and a built-in name whose recipient slot is not an address, unless the table has an entry.
   - The account's own `execute(target, fn, args)` is unwrapped, because the call it makes sees invoker auth and never reaches `__check_auth`.
   - `to` is decoded as `MuxedAddress`, so G, C, M and W all work. Storage is keyed by the base address and never by a `MuxedAddress`.
3. **Checks, in order:**
   - An owner `allow` skips every check.
   - A STRONG fingerprint hit on a different address gives `#3902`.
   - Unless the base was paid before, a SUFFIX hit gives `#3907` (install param `suffix_rule`).
   - A STRONG or SUFFIX hit on the full M/W strkey with a different base gives `#3904`, even when that base was paid before.
   - With `use_registry`, a registry listing gives `#3903`.
4. **History.** The first payment wins: fingerprints are recorded only when absent, and their TTL is refreshed on exact matches.
   - Only a SAC (Stellar Asset Contract) `transfer` or `transfer_from` of at least `LEARN_FLOOR` (1,000,000 base units, 0.1 of a 7-decimal asset) teaches history.
   - Approvals, `mint`/`set_admin`, decoder-table recipients, payments in other tokens and dust are all checked, but never learned. Auth contexts can be declared in a signed tree and never run (OZ #1025, see Known limits), so cheap or fake-token contexts must not teach.
   - `known` in the install params (at most 20) and `remember` (owner, via `execute`) seed addresses the owner already trusts.

Install params (`DoppelParams`): `require_all_signers`, `suffix_rule`, `use_registry`, `strict` (all `bool`), and optional `known: Vec<Address>`, which is used once at install and never stored. The fallback for missing params is `{require_all_signers: false, suffix_rule: true, use_registry: true, strict: false}`.

Owner functions (`allow`, `revoke_allow`, `remember`) take the account's auth and must be called through `account.execute(policy, fn, [account, ..])`. A direct call re-enters the policy from the account's `__check_auth` and fails. `extend()` is an instance TTL keepalive anyone can call.

## Privileged roles

Every privileged action emits an event:
- registry: `report`, `revoke`, `revoke_batch`, `pause`/`unpause`, `propose_attestor`/`apply_attestor`/`cancel_attestor`, `propose_admin`/`accept_admin`/`cancel_admin`;
- policy: the upgrade, decoder and signer-policy propose/apply/cancel calls, `propose_admin`/`accept_admin`/`cancel_admin`, `allow`/`revoke_allow`, `remember`, `install`, `uninstall`.

Admin handover on both contracts is two-step and delayed. The current admin proposes. The nominee can accept only after the delay and before the proposal expires. Until then the current admin can cancel, which blunts a stolen key.

| Role | Can | Cannot |
|---|---|---|
| Policy admin | Propose code changes, decoder entries, signer-policy approvals and an admin handover; execute them inside their window; cancel them | Change anything without waiting `upgrade_delay` ledgers in public. Take over immediately with a stolen key (the handover waits, and the real admin can cancel it). Stop an owner from removing Doppel during the delay |
| Account owner (passkey) | `allow`/`revoke_allow`/`remember` via `execute`; install or remove Doppel; choose `strict`, `use_registry`, `suffix_rule`. Any rule that can call `account.execute(policy, ..)` holds this power (OZ #1039) | Install Doppel without an approved signer policy beside it, or remove another policy from a rule Doppel guards. Change another account's history, params or overrides (every key starts with the account) |
| Registry attestor | `report` up to 50 addresses per call, with a lifetime clamped to the network max TTL | Shorten or delete a listing, pause, rotate keys, or touch the policy. Listings expire on their own at `expires` |
| Registry admin | `revoke`/`revoke_batch`, instant `pause`/`unpause`, propose and apply an attestor rotation or admin handover after the registry `delay`. Because it can rotate the attestor to any key it controls, it can also report, but only after a public `attestor_proposed` and the delay | Move funds or touch the policy. Wallets with `use_registry: false` ignore the registry entirely |
| Anyone | `is_listed`, `threat`, views, `extend` (TTL keepalive) | Anything that changes listings, history, decoders or code |

OZ #1039 caveats for owners and wallet builders:
- Never create a `CallContract(DOPPEL)` rule, or any rule that can reach `execute(policy, ..)`, with weaker signers than rule 0. That rule controls overrides (`allow`) and history (`remember`) for every rule.
- Keep agent keys on `CallContract(token)` rules with [threshold, Doppel].
- Do not put Doppel on a social-recovery rule. Recovery completes with an empty signer set, which Doppel refuses (`#3901`).
- A payee list composes with Doppel on an agent rule (a fixed list plus lookalike checks, within OZ's limit of 5 policies per rule): `doppel-allowlist` for v0.8 accounts today, or OZ `recipient_guard`, which is on OZ `main` and `v0.9.0-rc.1` but not in v0.8.0.

## Error codes

OZ reserves 3900 to 3999 for third-party policies. Callers see an auth failure, and the code shows up in simulation diagnostics.

| Code | Name | Meaning |
|---|---|---|
| 3901 | `NoSigner` | No authenticated signer, or a payment without every rule signer under the `require_all_signers` opt-in |
| 3902 | `Lookalike` | STRONG (4+4) lookalike of an address this account paid before |
| 3903 | `KnownPoisoner` | Destination is listed in the registry |
| 3904 | `MuxedLookalike` | Full M/W strkey looks like a paid muxed address with a different base |
| 3905 | `BadArgs` | The account's own `execute`/`remove_policy` args, or a decoder-table arg, are not decodable |
| 3906 | `UnsupportedRule` | Install on a rule type other than `Default` or `CallContract` |
| 3907 | `SuffixLookalike` | SUFFIX (last 4) lookalike of a paid address |
| 3908 | `NotInstalled` | `uninstall` for an (account, rule) that has no install params |
| 3909 | `NoPendingAdmin` | `accept_admin`/`cancel_admin` with no nomination |
| 3910 | `NeedsSignerPolicy` | Doppel would be a rule's only policy (install, enforce, or removing the last other policy) |
| 3911 | `NoPendingChange` | Executing or cancelling an upgrade, decoder or signer-policy change with nothing proposed |
| 3912 | `Timelocked` | Executing a proposal before its `eta` |
| 3913 | `UnknownCall` | `strict` wallet calling a function Doppel cannot decode |
| 3914 | `TooManyKnown` | More than 20 addresses in `known` or `remember` |
| 3915 | `SignerPolicyNotApproved` | Install next to policies none of which run approved signer-policy code |
| 3916 | `UseRemovePolicy` | `execute(policy, "uninstall", ..)`; use the account's `remove_policy` |
| 3917 | `ProposalExpired` | Executing a proposal after `eta + upgrade_delay` |
| 3918 | `DelayTooShort` | Constructor `upgrade_delay` below `MIN_DELAY` (10) |
| 3919 | `DelayTooLong` | Constructor `upgrade_delay` above `MAX_DELAY` (535,680) |

Registry errors: `1 EmptyBatch`, `2 BatchTooLarge` (over 50), `3 BadLifetime` (0), `4 NotListed`, `5 NoPendingAdmin`, `6 NoPendingChange`, `7 Timelocked`, `8 ProposalExpired`, `9 DelayTooShort`, `10 DelayTooLong`. The registry constructor is `(admin, attestor, delay)`, with `delay` in `MIN_DELAY..=MAX_DELAY` (10 to 535,680).

Allowlist errors (`doppel-allowlist`, also in the third-party range):

| Code | Name | Meaning |
|---|---|---|
| 3930 | `RecipientNotApproved` | The transfer's recipient (muxed resolved to its base) is not on the rule's list |
| 3931 | `NotTransfer` | A call on the rule other than `transfer`, or a non-contract context |
| 3932 | `OnlyCallContract` | Install on a rule type other than `CallContract` |
| 3933 | `TooManyRecipients` | More than 32 approved recipients for one rule |
| 3934 | `NotInstalled` | No list for this account and rule |
| 3935 | `AlreadyInstalled` | Install where a list already exists |
| 3936 | `NoSigner` | No authenticated rule signer |
| 3937 | `NeedsSignerPolicy` | The allowlist would be the rule's only policy |
| 3938 | `BadArgs` | The transfer's recipient argument is missing or not an address |

## Variant codes

`report(addrs, lifetime, variant)` stores `variant: u32` on each listing, `threat(addr)` returns it, and the `reported` event carries it. The contract stores the value opaquely and never interprets it. The backend attestor writes bit flags, ORed together:

| Flag | Value | Meaning |
|---|---|---|
| `STRONG` | 1 | Shares the first 4 and last 4 chars with a victim's real counterparty |
| `SUFFIX` | 2 | Shares only the last 4 chars |
| `MUXED` | 4 | Lookalike of a muxed (M/W) address |
| `MEMO_COPY` | 8 | Dust from this address carried the victim's real memo |

For example, `9` means `STRONG` + `MEMO_COPY`.

## Build metadata

The deployed policy embeds SEP-49 `binver` = `0.2.1` and the registry `0.2.0` (`contractmeta!`), so watchers can read the version of a proposed wasm during its delay. Release builds run `scripts/ci/contracts-build.sh` in the digest-pinned `stellar/stellar-cli` image. They embed `bldimg`, `bldopt`, `source_sha256` and `source_uri` (SEP-58) and `source_repo` (SEP-55), and `scripts/ci/sep58-verify.sh` rebuilds each wasm from only its own metadata and compares bytes. See [docs/RELEASE.md](../docs/RELEASE.md).

The pinned image rebuilds the deployed testnet wasm byte for byte (policy `89072c7f...5ad0` with its recorded meta replayed from this commit's archive, registry `efd895ee...0ffc` as a plain build); `scripts/ci/check-deployed.sh` checks both against the chain.

The deployed 0.2.1 policy records `source_repo`; the registry's is blank. Every `DoppelError` and `RegistryError` variant has a doc comment, which the contract spec carries (`SCSpecUDTErrorEnumCaseV0.doc`). SAK and generated bindings decode names from it.

`doppel-allowlist` embeds `binver` = `0.1.0` and a doc comment on every error variant. Its deployed wasm (`c6fe550e...4924`) came from a local `stellar contract build`, not the pinned release image, and carries no SEP-58 source metadata; a local rebuild on 2026-12-25 gave the same hash, and so did the Soroban Verifier's.

### Demo v1

v1 still records muxed history but does not enforce `#3904`. Demo proof 5 deploys v1 with `upgrade_delay` = 10 (the minimum, labeled), lets a muxed lookalike through, then calls `propose_upgrade` and, after the delay (and before it expires, 10 ledgers later), `execute_upgrade` with the default build's hash. The same payment then fails on every installed wallet, which `v1_passes_muxed_lookalike_until_one_upgrade_blocks_it_on_three_wallets` runs on the real artifacts.

## Agent allowlist (`doppel-allowlist`)

For an agent key on a `CallContract(token)` rule, OZ v0.8.0 offers a budget (spending limit) but no way to say "only these payees". `doppel-allowlist` adds that, with the OZ v0.8 `Policy` shape (`install`, `enforce`, `uninstall`) and the same hand-copied `ContextRule` types as `doppel-policy` ([`oz.rs`](doppel-allowlist/src/oz.rs)).

- Install params `AllowlistParams { recipients: Vec<Address> }`, duplicates dropped, at most `MAX_RECIPIENTS` = 32 (`#3933`). State is one persistent entry per (account, rule id).
- `install`, `enforce`, `uninstall`, `add_recipient` and `remove_recipient` all call `require_auth` on the account.
- `install` accepts only a `CallContract` rule (`#3932`) that lists another policy (`#3937`). On a `Default` rule it would refuse the account's own governance calls.
- `enforce` passes only `transfer` (`#3931` otherwise, as OZ spending limit does), reads `to` as a `MuxedAddress`, resolves M/W to the base, and refuses a base that is not approved (`#3930`). It also refuses an empty authenticated-signer set (`#3936`), because OZ v0.8 skips its own signer check once a rule has policies.
- `add_recipient` / `remove_recipient` take `(account, rule_id, recipient)` and emit `recipient_added` / `recipient_removed`. The owner calls them directly; the account's `__check_auth` then matches the call against its rules, and a `CallContract(token)` agent rule never matches a call into the allowlist, so the agent cannot widen its own list (tested, and refused at simulation on testnet with OZ `#3002`).
- Views: `recipients(account, rule_id)` and `is_approved(account, rule_id, recipient)`, no auth.
- No admin, no upgrade, no constructor.

Limits: muxed recipients resolve to their base, so approving an exchange's `G...` approves every deposit id at it (OZ `recipient_guard` on `main` matches muxed addresses exactly). Removing the allowlist from a rule that holds Doppel follows Doppel's rule: remove Doppel first, then the allowlist, then add Doppel back. AI-written and tested, not audited. Testnet proofs: [`../proofs/agent-allowlist.json`](../proofs/agent-allowlist.json).

## Tests (144)

The test token is a real Stellar Asset Contract. G recipients get a classic account and trustline in the test ledger (through the SDK host, as the SDK's own SAC tests do). Test amounts are whole units of the 7-decimal asset.

Every policy test uses `Env::default()` without `reset_unlimited`, so the SDK's mainnet per-invocation limits are enforced on every call, with the policy and registry running as wasm.

Policy tests run the **real OZ v0.8.0 account wasm** (`doppel-policy/tests/fixtures/oz_account_v080.wasm`, sha256 `c514d35e...b9e1`, fetched from testnet by hash), the real Ed25519 verifier wasm (`60e8798d...b477`), and the real OZ simple threshold wasm (`oz_simple_threshold_v080.wasm`, `f72a11de...4a94`, from testnet `CAZ2WFUD...VS4S`). Wallets use the deployed pairing, rule 0 = [threshold(1), Doppel]; only the refusal tests build a Doppel-only rule. Every account authorization uses real ed25519 signatures over the OZ `AuthDigestPreimage`. No policy test calls `mock_all_auths`. Narrow `mock_auths` is used only for non-account roles: the registry attestor, the policy admin, and the SAC issuer.

Shared vectors: `packages/check/vectors.json` holds 59 live mainnet pairs (44 STRONG, 15 SUFFIX). The muxed lookalikes in the tests were ground offline with `stellar-strkey` 1.0.0 by searching the muxed id until the last 4 chars matched: M (muxed account) and W (muxed contract), each in a STRONG and a SUFFIX variant. Property tests (proptest) run under plain `cargo test`.

**doppel-match (15)**: `all_census_pairs_classify_as_labeled`, `census_pairs_through_host_strkeys_match_fingerprints`, `loss_pairs_are_suffix_only_and_rejected_by_suffix_tier`, `equal_addresses_never_match`, `kind_mismatch_never_matches`, `length_mismatch_never_matches`, `unrelated_random_pairs_do_not_match`, `muxed_m_lookalikes_classify`, `muxed_prints_use_full_strkey_and_base`, `plain_destination_has_no_muxed_prints`, `w_muxed_contract_prints_and_kind`, `muxed_w_lookalikes_classify_and_parse_as_muxed_address`. Properties (proptest): `middle_changes_keep_a_strong_match` (valid strkeys, middle changed with the checksum compensated), `an_address_never_matches_itself`, `short_suffix_is_never_a_match`.

**doppel-registry (30)**: `reported_address_is_listed_with_metadata`, `unreported_address_is_not_listed`, `is_listed_requires_no_auth`, `listing_ends_after_expires_ledger`, `lifetime_is_clamped_to_max_ttl_instead_of_trapping`, `third_party_ttl_extension_does_not_extend_listing`, `expired_entry_is_gone_after_ttl_and_cannot_be_restored`, `rereport_keeps_first_seen_and_never_shortens_expiry`, `batch_report_lists_every_address`, `report_by_non_attestor_is_rejected`, `report_rejects_empty_oversized_and_zero_lifetime`, `admin_revoke_delists`, `revoke_by_non_admin_is_rejected`, `revoke_of_unlisted_address_fails`, `attestor_rotation_waits_for_delay_then_applies`, `attestor_rotation_by_non_admin_is_rejected`, `proposals_expire_after_their_window`, `constructor_rejects_delay_above_maximum`, `constructor_rejects_delay_below_minimum`, `extend_keeps_instance_alive_without_auth`, `privileged_actions_emit_events`, `admin_transfer_is_two_step`, `transfer_admin_by_non_admin_is_rejected`, `accept_admin_needs_the_nominee`, `current_admin_can_cancel_a_stolen_key_handover`, `pause_hides_every_listing_until_unpause`, `pause_by_non_admin_is_rejected`, `revoke_batch_delists_listed_addresses_and_skips_others`, `revoke_batch_is_admin_only_and_bounded`. Property (proptest): `expires_never_decreases_on_rereport`.

**doppel-allowlist (12)**, in `doppel-allowlist/tests/allowlist.rs`, on the same real OZ account, verifier and threshold wasm through doppel-policy's test world. Account auth is real ed25519 throughout; two tests call the policy directly with narrow `mock_auths` for the account to reach its internal guards: `approved_recipient_is_paid_and_unapproved_is_refused`, `muxed_recipients_resolve_to_their_base`, `install_caps_recipients_after_dropping_duplicates`, `cap_error_code_is_too_many_recipients`, `owner_edits_the_list_and_the_agent_cannot` (the agent's own `add_recipient` fails `__check_auth` with OZ `3002` UnvalidatedContext), `only_transfer_passes_on_the_rule`, `install_needs_a_call_contract_rule_and_a_signer_policy`, `enforce_refuses_without_a_signer_or_a_list`, `removing_the_rule_or_the_policy_drops_the_list`, `two_rules_and_two_wallets_keep_separate_lists`, `doppel_still_blocks_an_approved_but_listed_recipient`. Property (proptest): `passes_iff_approved`.

**doppel-policy (87)**, against the real OZ account and threshold wasm, with a real SAC.

`tests/policy.rs` (41):
- Fixture and interop: `fixtures_match_testnet_wasm_hashes`, `context_rule_shape_matches_replica`, `muxed_w_destination_decodes_through_sdk28_account`, `real_stellar_asset_contract_transfer_is_checked`.
- Lookalikes: `first_payment_records_fingerprint_and_moves_funds`, `lookalike_blocked`, `suffix_lookalike_blocked`, `suffix_rule_off_passes_suffix_lookalike_but_blocks_strong`, `every_census_lookalike_blocked_after_paying_the_real_address` (all 59 pairs), `muxed_strong_lookalike_blocked`, `muxed_suffix_lookalike_blocked`, `muxed_contract_w_lookalikes_blocked`, `muxed_lookalike_blocked_even_if_its_base_was_paid_before`, `same_muxed_base_with_new_memo_id_passes`.
- Registry: `registry_blocks_with_no_history`, `allow_overrides_registry_listing`.
- Call shapes: `approve_to_lookalike_spender_blocked`, `transfer_from_to_lookalike_blocked`, `execute_wrapped_transfer_to_lookalike_blocked`, `execute_wrapped_approve_to_lookalike_blocked`, `token_name_without_address_arg_has_no_recipient`, `non_payment_calls_pass_after_signer_check`.
- Overrides: `allow_override_via_execute`, `direct_allow_call_fails_with_reentry`.
- Signers: `empty_signer_map_fails_no_signer`, `bad_signature_rejected`, `partial_signers_rejected_unless_relaxed`, `naive_policy_authorizes_without_any_signature` (shows the v0.8 hazard that makes the signer check mandatory).
- Lifecycle: `install_rejects_create_contract_rule`, `agent_call_contract_rule_blocks_lookalike`, `uninstall_cleans_params_and_stops_enforcement`, `enforce_refuses_to_be_the_only_policy`, `enforce_without_install_params_uses_strict_defaults`, `upgrade_changes_behavior_for_two_installed_accounts`, `v1_passes_muxed_lookalike_until_one_upgrade_blocks_it_on_three_wallets`, `upgrade_by_non_admin_rejected`, `extend_keeps_policy_instance_alive_without_auth`.
- Privileged roles: `admin_transfer_is_two_step_and_old_admin_loses_upgrade`, `transfer_admin_by_non_admin_rejected`, `owner_actions_emit_events`.
- Limits: `transfer_check_fits_mainnet_limits_with_policy_as_wasm`.

`tests/guarantees.rs` (20):
- Invariant (proptest): `doppel_with_threshold_passes_only_if_threshold_alone_passes`.
- Timelock: `constructor_fixes_and_publishes_the_upgrade_delay`, `upgrade_waits_for_the_delay_and_can_be_cancelled`, `only_the_admin_can_propose_execute_or_cancel`.
- Exit and pairing: `removing_the_other_policy_is_refused_but_removing_doppel_passes`, `exit_paths_skip_every_check_except_signers`, `doppel_alone_on_a_rule_only_allows_exit`.
- Decoders and strict: `decoder_changes_are_timelocked_admin_only_and_evented`, `decoder_arg_must_hold_an_address`, `strict_mode_refuses_unknown_calls_but_passes_known_ones`, `mint_and_set_admin_recipients_are_checked`.
- Params: `use_registry_off_ignores_listings`, `known_and_remember_are_bounded`, `zero_approve_always_passes_so_allowances_can_be_revoked`.
- Signer policies, expiry and admin: `install_needs_an_approved_signer_policy_beside_it`, `signer_policy_allowlist_is_seeded_with_oz_thresholds_and_timelocked`, `proposals_expire_after_their_window`, `constructor_rejects_delay_below_minimum`, `current_admin_can_cancel_a_stolen_key_handover`, `weighted_threshold_fixture_is_the_allowlisted_oz_code_and_pairs_with_doppel` (fixture `oz_weighted_threshold_v080.wasm`, `79b4e299...5d13`).

`tests/audit_findings.rs` (6). These are the audit proofs of concept; they keep their original names and now assert the fixed behavior: `audit_upgrade_drains_doppel_only_wallet_without_any_signature` (C1), `audit_upgrade_freezes_threshold_paired_wallet_and_blocks_remove_policy` (C1), `audit_router_recipient_bypasses_lookalike_check` (H1), `audit_execute_uninstall_bricks_account` (M1), `audit_lookalike_paid_first_becomes_canonical` (M2), `audit_registry_admin_can_report_via_set_attestor` (L2, documented and now delayed).

`tests/audit_rereview.rs` (3), the re-review PoCs, flipped the same way: `rereview_cross_rule_remove_leaves_doppel_alone_then_upgrade_drains` (N1), `rereview_exit_uninstall_downgrades_strict_mode` (N2), `rereview_strict_mode_passes_builtin_name_with_odd_signature` (N3).

`tests/audit_rereview2.rs` (4), the second re-review. The PoCs were inverted and renamed without their `_open` suffix:
- `rereview2_require_all_signers_bricks_backup_signer_wallet` (N7: the backup key alone removes the lost signer and pays a real recipient)
- `rereview2_owner_authorized_vault_transfer_skips_lookalike_check` (N8: the vault transfer to a lookalike is refused)
- `rereview2_huge_delay_saturates_eta_and_freezes_changes` (N9: capped at `MAX_DELAY`)
- `rereview2_window_is_inclusive_at_eta_plus_delay` (verified behavior)

`tests/audit_rereview3.rs` (3), the third pass. The `_open` tests assert the two documented limits:
- `rereview3_threshold_two_of_three_blocks_single_signer_remove_signer` (verified: the real OZ threshold owns quorum for `remove_signer`)
- `rereview3_single_signer_escapes_require_all_signers_via_remove_signer_open` (R3-1, documented under Signers)
- `rereview3_removing_the_last_signer_kills_the_rule_open` (R3-2, documented under Known limits)

`tests/round2.rs` (6), covering declared-but-unexecuted contexts (R1, OZ #1025) and CAP-71 delegation:
- `r1_declared_transfer_to_a_lookalike_reverts_the_tree_once_the_twin_is_known`
- `r1_declared_dust_or_non_sac_transfer_teaches_nothing`
- `r1_declared_sac_transfer_above_floor_still_teaches_before_the_twin_is_known` (the documented limit)
- `approve_mint_and_decoder_recipients_are_checked_but_never_learned`
- `delegate_checks_but_never_learns_its_parents_payments`
- `transfer_from_is_checked_for_any_spender_but_learned_only_as_spender`

`tests/forward_compat.rs` (4), on an OZ main account (`239b89c`, fixture `oz_account_main_239b89c.wasm`, sha256 `a1c77d78...38dd`):
- `main_account_fixture_hash`
- `main_account_blocks_lookalikes_and_listed_destinations`
- `main_account_keeps_exit_and_signer_policy_guards`
- `main_account_rejects_a_tree_declaring_a_lookalike_payment`

## Budget and limits

Measured in `transfer_check_fits_mainnet_limits_with_policy_as_wasm`. The OZ account, Ed25519 verifier, Doppel policy and registry all run as wasm, under the SDK's enforced mainnet limits, with the deployed [threshold(1), Doppel] pairing and a real Stellar Asset Contract. Captured on 2026-12-24:

```
$ cargo test -p doppel-policy --test policy mainnet_limits -- --nocapture
BUDGET full transfer, muxed first payment: cpu=4602476 mem=3924892
BUDGET full transfer, G first payment:     cpu=4376457 mem=3909217
BUDGET __check_auth, first payment:        cpu=4162819 mem=3897748
BUDGET __check_auth, blocked lookalike:    cpu=3065322 mem=2660411
test transfer_check_fits_mainnet_limits_with_policy_as_wasm ... ok
```

Invocation resources for the worst case (muxed first payment) from the same run: 4,348,599 instructions (mainnet limit 400M), 26 ledger entries read (1 disk, 25 memory), 7 entries written, 1,140 write bytes and 1,092 event bytes.

## Fuzzing (`fuzz/`)

A cargo-fuzz crate, following the Stellar fuzzing guide. It has its own workspace and lockfile, is excluded from the contracts workspace, and needs nightly plus `cargo install cargo-fuzz`.

```bash
rustup component add rust-src --toolchain nightly
cd contracts
cargo +nightly fuzz run --sanitizer=thread --build-std --fuzz-dir fuzz match_strkey -- -max_total_time=60
cargo +nightly fuzz run --sanitizer=thread --build-std --fuzz-dir fuzz policy_recipient -- -max_total_time=60
```

`--sanitizer=thread --build-std` is the guide's macOS workaround (rs-soroban-sdk#1056); the contract crates' `cdylib` does not link under the default sanitizer there. Rerun on 2026-12-24 for 300 seconds per target on an Apple Silicon laptop: `match_strkey` ran 174,503 inputs and `policy_recipient` ran 23,937 inputs (5,177 coverage edges), with no crash, panic or artifact. Nothing runs them in CI yet.

- `match_strkey`: for raw bytes and for valid G and M strkeys, `classify` is total and symmetric, fingerprints are exact strkey slices, and equal fingerprints of distinct keys are exactly STRONG.
- `policy_recipient`: for any call shape and argument values (any built-in name, `execute`, removals, unknown calls, strict or not), `enforce` either passes or fails with a Doppel error from 3901 to 3918, never with a host trap or a panic. Auth is mocked there; account auth is covered by the test suite.

## Lookalike grinder (`tools/grind`)

An off-chain CLI that plays the attacker for the testnet demo. It is a standalone crate with its own lockfile, excluded from the workspace, so `stellar contract build` and `cargo test` above never touch it.

```bash
cd contracts/tools/grind
cargo build --release
B=target/release/grind
$B suffix  <G-target> --out ../../../proofs/.keys/suffix.json   # last 4 equal, first 4 differ
$B birthday           --out ../../../proofs/.keys/birthday.json # two fresh keys sharing 4+4
$B muxed   <M-target> --out ../../../proofs/.keys/muxed.json    # STRONG M lookalike
$B bench --seconds 10
cargo test   # 8 tests, not counted above
```

Measured on 2026-12-24 on an 8-thread Apple silicon laptop, at load average 16 with other builds running:

```
$ ./target/release/grind bench --seconds 10
{"mode":"bench","stats":{"keys_per_second":50555.0,"seconds":10.015786917,"tries":506346},"threads":8}
```

At that rate a suffix-only lookalike (about 2^20 keys) takes about 21 seconds on average, and a fixed-target 4+4 G lookalike (about 2^32 keys) about 24 hours.

A suffix-only lookalike needs about 2^20 keys. A birthday pair needs about 2^16 keys, which is not the cost of hitting a fixed target with 4+4 (about 2^32 keys). An M lookalike is fast because only about 12 prefix bits come from the key and the memo id supplies the suffix.

Secrets (`S...`) go only to the output file. It is created with mode 0600, never overwritten without `--force`, and its directory gets mode 0700 and a `*` `.gitignore`. Stdout shows the same record with secrets removed.

## Known limits

- **A rule can lose its last signer (R3-2, from OZ).** OZ lets the last signer of a rule remove itself. With threshold 1 the call passes, and OZ keeps the rule because it still has policies. The rule then has no signer and no exit: Doppel refuses exits with zero signers, and so does the threshold. `rereview3_removing_the_last_signer_kills_the_rule_open` shows it. Wallets should never remove a rule's last signer. A guard is a v0.3 candidate: refuse `remove_signer` on the authorizing rule when it has one signer. The deployed wasm (0.2.1, the same logic as 0.2.0) does not have it.
- **Rearranging a rule that holds Doppel.** Any `remove_policy` of another policy on such a rule is refused (`#3910`), even when a signer policy would remain. The owner removes Doppel first.
- **Declared contexts that never run (R1, [OZ #1025](https://github.com/OpenZeppelin/stellar-contracts/pull/1025)).** The account passes every context of the signed tree to `enforce`, including ones declared under the call that never execute.
  - Once the real twin is known, a declared transfer to its lookalike fails the whole tree (`#3902`).
  - Before the twin is known, a declared SAC transfer of at least `LEARN_FLOOR` to a lookalike teaches it as paid, without moving funds. This is the M2 first-seen limit at no cost to the attacker, but it needs the owner to sign a tree that visibly declares that payment.
  - Dust, approvals and non-SAC tokens never teach (`tests/round2.rs`).
  - Seed known counterparties with `known`/`remember`, and use `strict`, which refuses an undecoded dapp call as the tree's root.
- **CAP-71 delegation.** An account used as another account's delegate receives the parent's contexts. Doppel checks their recipients against the delegate's history (fail closed; an `allow` overrides), but never learns from them. That does not protect the parent's own history, so the parent needs its own Doppel.
- **Signer-policy approvals are not retroactive.** Withdrawing a hash from the allowlist only stops new installs; wallets already paired with it keep working. The OZ simple and weighted threshold hashes are pinned with fixtures and provenance tests.
- **Other rules bypass Doppel.** OZ lets the signer pick the rule for each context. Any other `Default` rule, or a `CallContract` rule without Doppel, moves funds unchecked. Install Doppel on every rule that can move funds; the contract cannot enforce coverage across rules.
- **Routers and unknown functions.** Without a decoder entry, a router that pulls funds and pays `to` from its own balance is invisible to Doppel. Only the pull to the router is checked. Decoder entries cover known routers. `strict` refuses the rest, at the cost of refusing every unlisted contract function. `strict` is off by default.
- **History starts at install.** Doppel learns only from outbound payments it sees, plus what `known`/`remember` seed (20 per call). An unseeded counterparty, including one the wallet only received from, can still lose to a lookalike paid first, which then owns that fingerprint. Wallet clients should seed past recipients and senders at install.
- **After the timelock, new code is trusted.** The delay gives owners time to leave. It does not limit what live code does to wallets that stay. Publish a reproducible build of every proposed hash so owners can review it during the delay.
- **One admin key.** Both contracts share a single-signer admin. A multisig admin, held apart from the registry admin, is the next step.
- **Signer-policy approval is by code hash.** An approved hash is trusted to check signers; the policy instance's own configuration (for example a threshold of 1) is the owner's choice.
- **Matching is exact.** Visually similar base32 characters (O/Q, U/V, M/N), prefix-only lookalikes, and C lookalikes of a G suffix are not caught. 4+4 on a G address is 32 bits.
- **`enforce` runs inside `__check_auth`**, so it also runs for auth contexts that never execute (simulation, or a transaction that fails later). On-chain, history written there rolls back with the failed transaction. Recording-mode simulation does not run `__check_auth` at all.
- **SUFFIX false positives.** With H past recipients, about H in 1,000,000 new recipients collide. The fix is one `allow` through `execute`.
- **TTL.** History entries extend to 30 days when touched. On mainnet the minimum persistent TTL is about 120 days, so the extension rarely matters. Archived history must be restored with the transaction (fees apply), and it never silently disables protection.
