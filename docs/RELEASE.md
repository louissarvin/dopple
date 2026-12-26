# Releasing the contracts with verified source

This is how `doppel-policy` and `doppel-registry` get from a git tag to a wasm that anyone can tie back to this repository, and what to do once the repository is public.

## Where things stand

The canonical testnet pair (`CCK74XVR...A5YF`, `CDT4WYV3...COGE`) was built locally with Stellar CLI 30.1.0 and rustc 1.100.1. The registry carries no source metadata. The policy was upgraded in place to 0.2.1 on 2026-12-26, a wasm built in the pinned image that records `bldimg`, `bldopt` and `source_repo`. The Stellar Registry lists them as `unverified/doppel-policy` 0.2.1 and `unverified/doppel-registry` 0.2.0. Stellar Expert shows no badge. What can be shown today:

- This repository rebuilds the deployed bytes: CI does it on every push (see below).
- The [Soroban Verifier](https://sv.blocksmith.co/query) rebuilt the policy, the registry and `doppel-allowlist` (`CAKHK5I3...E7D3`) from uploaded source and published `verified` on 2026-12-25 (step 8; ids in `deployments/testnet.json` `.contracts.*.sourceVerification`).
- The policy's 0.2.1 wasm `89072c7f...` (live since `execute_upgrade` at ledger 6,449,467, `proofs/policy-upgrade.json`) records `bldimg`, `bldopt` and `source_repo`, but no `source_sha256` or `source_uri`. `check-deployed.sh` rebuilds it from this commit's source archive with its meta replayed (`sep58-verify.sh` with `ALLOW_NO_SOURCE_SHA=1`, which skips the archive hash check only when the wasm records none). While an upgrade is pending (`.contracts.<c>.pendingUpgrade`), it instead requires the proposed wasm to rebuild from the commit.

## Two ways to verify, one wasm

Each release wasm carries the metadata for both Stellar verification schemes, so a verifier can use either.

| | [SEP-58](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0058.md) (rebuild) | [SEP-55](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0055.md) (attestation) |
|---|---|---|
| Question it answers | Does this source rebuild to these exact bytes? | Did this repository's CI build these bytes? |
| What the wasm records | `bldimg`, `bldopt`, `source_sha256`, `source_uri` | `source_repo=github:<owner>/<repo>`, optionally `home_domain` |
| What a verifier needs | Docker and the source archive | The GitHub attestations API |
| Tooling | [stellar-contract-verify](https://github.com/stellar-experimental/stellar-contract-verify-plugin), or `scripts/ci/sep58-verify.sh` | `gh attestation verify`, Stellar Expert once its pipeline runs again |

Both are drafts. As of the 2026-11-12 developer meeting, Stellar Expert was not running its verification pipeline, so attestations do not show there yet.

## The pinned build environment

| Item | Value |
|---|---|
| Build image (`bldimg`) | `docker.io/stellar/stellar-cli@sha256:e52b73bd1ddd4509663ce0ce9f962801361076af62e6a474dab2f271f49c6ca5` |
| Image tag it resolves | `30.1.0-rust1.100.1-slim-trixie-amd64` (single-arch linux/amd64 manifest) |
| Inside the image | stellar 30.1.0 (`91ab0ef`), rustc 1.100.1, entrypoint `stellar`, workdir `/source` |
| Build flags (`bldopt`) | `--locked`, `--package=<crate>` |
| Source archive | `stellar contract build archive` of the committed `contracts/` tree: one top-level `source/` directory, normalized mtimes and owners, so the same commit always gives the same bytes |

`bldimg` has no tag in it because stellar-contract-verify only trusts `docker.io/stellar/stellar-cli@sha256:<digest>` by default. The image's toolchain is the one the deployed wasm records (`rsver` 1.100.1, `cliver` 30.1.0#91ab0ef).

The release build passes its meta in this order, and a verifier replays it in the same order so the `contractmetav0` section comes out byte-identical:

```
bldimg=docker.io/stellar/stellar-cli@sha256:e52b73bd...
bldopt=--locked
bldopt=--package=doppel-policy
source_sha256=<sha256 of doppel-contracts-src-v<version>.tar.gz>
source_uri=https://github.com/<owner>/<repo>/releases/download/contracts-v<version>/doppel-contracts-src-v<version>.tar.gz
source_repo=github:<owner>/<repo>
home_domain=<domain>   # only if the CONTRACTS_HOME_DOMAIN variable is set
```

## Workflows

### `.github/workflows/ci.yml`

On every push to `main`, every pull request, and by hand:

| Job | What it runs |
|---|---|
| Lint workflows | actionlint 1.7.12 (pinned image) over `.github/workflows` |
| Typecheck, lint, test | `bun install --frozen-lockfile`, `bun run typecheck`, `bun run lint`, `bun run test` (8 suites), then `web` typecheck, lint and vitest. A Postgres 16 service turns on the backend's opt-in DB suite; the suites that spend testnet funds or download from the data lake stay skipped |
| Contracts | rustc 1.100.1 with `wasm32v1-none`, Stellar CLI 30.1.0, `cargo test --locked` (132 tests) |
| Reproducible wasm | `scripts/ci/contracts-build.sh` builds both crates from the source archive in the pinned image, then `scripts/ci/check-deployed.sh` fetches the canonical testnet wasm and checks it |

`check-deployed.sh` fetches each contract in `deployments/testnet.json` by id and requires the recorded `wasmSha256`. If the deployed wasm records `source_uri`, it downloads that archive and rebuilds the wasm from its own meta. If not, which is the case today, it requires the plain build of the commit under test to match byte for byte. The job keeps working across the switch to verified source without edits.

Daily (and by hand) it also runs `bun run verify`, which re-checks the 37 on-chain proof transactions without keys.

### `.github/workflows/release-contracts.yml`

Runs on a pushed tag `contracts-v<semver>`, or by hand for an existing tag. Every action is pinned to a commit sha; the workflow token is read-only except in the job that publishes.

1. **build**: refuses tags that are not on the default branch, writes the source archive, builds both crates in the pinned image with the meta above, and refuses to continue if either wasm's `binver` differs from the tag version. Outputs `doppel-policy_v<version>.wasm`, `doppel-registry_v<version>.wasm`, the archive and `SHA256SUMS`.
2. **reproduce**: on a fresh runner, `scripts/ci/sep58-verify.sh` rebuilds each wasm using only the meta it records and the archive, and byte-compares. It only replays an allowlist of build flags. (stellar-contract-verify itself cannot run on a Linux runner yet: it makes the source tree mode 0700 for the runner's uid, and the image builds as uid 1000. It works on macOS with Docker Desktop.)
3. **release**: GitHub build-provenance attestation ([`actions/attest`](https://github.com/actions/attest), which `attest-build-provenance` v4 now wraps) for both wasm files and the archive, then a GitHub release holding all of them. It refuses to overwrite an existing release, because deployed wasm points at its `source_uri`.
4. **publish-testnet** (manual runs with `publish_testnet` ticked only): calls [`stellar-registry/actions`](https://github.com/stellar-registry/actions) `registry-publish-assets.yml`, which checks each asset's attestation and publishes it as `unverified/doppel-policy` and `unverified/doppel-registry` at the tag version.

SEP-55 suggests naming the workflow `release.yml`. The verification flow it defines reads `source_repo` and the attestation, not the file name, so `release-contracts.yml` keeps room for other release workflows.

## After the repository is public

Artifact attestations are free only for public repositories (private ones need GitHub Enterprise Cloud), so do this after publishing.

1. **Repository settings.**
   - Actions enabled; Settings, Actions, General, Workflow permissions: "Read repository contents and packages permissions". The workflows ask for anything more per job.
   - Settings, Rules, Rulesets: a tag ruleset for `contracts-v*` that restricts creation, update and deletion to maintainers. A release tag is what the attestation vouches for.
   - Optional: repository variable `CONTRACTS_HOME_DOMAIN`, only if that domain serves a `stellar.toml` for the project.
   - Add the topic `stellar-cli-plugin`. `stellar plugin search` finds plugins through GitHub, and `packages/cli` ships the `stellar-doppel` plugin.
2. **Check CI on `main`.** All jobs should pass on the first push. The reproducible-wasm job prints `ok doppel-policy 89072c7f... rebuilt from this commit with its recorded meta` and `ok doppel-registry efd895ee... (no source meta; this commit builds the same bytes)`.
3. **Bump the version.** Set `binver` in both `contractmeta!` calls to the release version, for example `0.3.0`. Versions 0.2.0 and, for the policy, 0.2.1 are taken in the Stellar Registry, and the registry refuses a second hash for the same version. This changes contract source, so the reproducible-wasm job fails on `main` until step 6 lands. Keep steps 3 to 6 short.
4. **Tag.** `git tag contracts-v0.3.0 <commit on main> && git push origin contracts-v0.3.0`. The release workflow builds, rebuilds, attests and publishes the GitHub release.
5. **Check the release from your laptop** before deploying anything:
   ```bash
   gh release download contracts-v0.3.0 --repo <owner>/<repo> --dir rel && cd rel
   shasum -a 256 -c SHA256SUMS
   gh attestation verify doppel-policy_v0.3.0.wasm --repo <owner>/<repo>
   gh attestation verify doppel-registry_v0.3.0.wasm --repo <owner>/<repo>
   stellar contract info meta --wasm doppel-policy_v0.3.0.wasm   # bldimg, source_sha256, source_uri, source_repo
   # independent rebuild (Docker Desktop on Apple silicon runs the amd64 image under Rosetta; slow but works)
   cargo install --locked --git https://github.com/stellar-experimental/stellar-contract-verify-plugin
   stellar contract verify --wasm doppel-policy_v0.3.0.wasm
   ```
6. **Deploy the release bytes and record them.** Deploy the downloaded `*_v0.3.0.wasm` files, not a local build: a local build has no source meta and a different hash.
   - `doppel-registry` has no code upgrade, and `doppel-policy` keeps the registry address from its constructor, so verified bytes on chain means a fresh pair, as with the four earlier redeploys. Move the current pair to `superseded` in `deployments/testnet.json`, record the new ids and hashes, update the places that pin the old ids (`grep -rn CDT4WYV3 CCK74XVR`), and let the attestor relist poisoners into the new registry.
   - Upgrading only the policy in place (`propose_upgrade`, then `execute_upgrade` after 17,280 ledgers) keeps both ids, but leaves the registry unverified, and CI's plain-build check for the registry then fails because its source changed. Prefer the fresh pair.
   - Once `deployments/testnet.json` names wasm that records `source_uri`, the reproducible-wasm job verifies it by rebuilding from the release archive.
7. **Publish to the Stellar Registry.** Both names are bound to their first publisher, `GCPMPPLQ...SLFH`, which is also the admin of both contracts. Do not put that key in GitHub. Publish from your machine with the attested release files:
   ```bash
   stellar registry publish --wasm doppel-policy_v0.3.0.wasm --wasm-name unverified/doppel-policy --binver 0.3.0 --source-account doppel-admin --network testnet
   stellar registry publish --wasm doppel-registry_v0.3.0.wasm --wasm-name unverified/doppel-registry --binver 0.3.0 --source-account doppel-admin --network testnet
   ```
   To publish from CI instead, use a dedicated publisher key under new names, then create an environment `testnet-registry` (required reviewers, deployment tags `contracts-v*`), store the key there as `REGISTRY_PUBLISH_SECRET_KEY`, change `name_prefix` in the workflow if needed, and run the workflow by hand with `publish_testnet` ticked.
8. **Third-party check.** The [Soroban Verifier](https://sv.blocksmith.co/docs/quick-start/submit-with-curl) (57Blocks, listed in stellar/ecosystem-resources) rebuilds contracts from `bldimg`, `source_uri` and `source_sha256`, or from a source archive you upload. Done for the current wasm on 2026-12-25: its preflight reported `missing_fields: ["source_sha256","source_uri"]` for all three contracts, so we uploaded the source (`git archive 57267a7:contracts` for policy and registry, `contracts/` without `target`, `fuzz`, `tools` and `test_snapshots` for the allowlist) with `bldopt: ["--package=<crate>"]`, ran a `dry_run: true` job for each, then published. All three are `verified` at `/api/verification/v1/wasms/<wasm_hash>.json`. Submitting accepts the verifier's terms, and a published report is permanent. Repeat this for every newly deployed wasm; the 0.2.1 policy was submitted the same way from `git archive 4625528:contracts` on 2026-12-26 (`.contracts.policy.sourceVerification`). A release wasm with `source_uri` needs no upload.
9. **Update the docs** (`README.md` "Source verification", `contracts/README.md`, `deployments/testnet.json` `sourceVerification`) with the new hashes and verifier results once the new pair is live.

## Checked before publishing (2026-12-24, local, no GitHub)

| Check | Result |
|---|---|
| `contracts-build.sh` in the pinned amd64 image, plain build of commit `57267a7` | policy `ac17fb93...286a`, registry `efd895ee...0ffc`: the deployed bytes (the policy's until its 0.2.1 upgrade) |
| Same with the arm64 manifest of the same tag | the same two hashes, so the build does not depend on host architecture |
| `check-deployed.sh` against testnet | both contracts `ok`, fetched by id |
| Release-style build with all meta (placeholder `github:example-owner/doppel`, arm64 image) | meta recorded in the order above; `sep58-verify.sh` rebuilt both byte-identical |
| stellar-contract-verify (`798ca7cf`) on that policy wasm | `Verified: 32537 bytes, sha256=e60e782f...` |
| actionlint 1.7.12, shellcheck 0.12.0 | clean |

Not checked: anything that needs GitHub (attestations, releases, the reusable publish workflow, the Stellar CLI action's own attestation check), and the release build in the amd64 image with real repository meta.

## Reproduce any of this locally

From a clean checkout (the archive step refuses a dirty tree), with Docker and Stellar CLI 30.1.0:

```bash
scripts/ci/contracts-build.sh /tmp/doppel-wasm       # plain build in the pinned image
scripts/ci/check-deployed.sh /tmp/doppel-wasm        # compare with testnet; run outside a dir with a .env
```

On Apple silicon the amd64 image runs under Rosetta, which is much slower than CI. `BLDIMG` and `PLATFORM` select another single-arch image (for example the arm64 digest of the same tag) for quick checks; the bytes are only canonical from the pinned amd64 image.

## Rollback

A release is a tag plus a GitHub release. If one is wrong before anything is deployed from it, delete both and tag again. After deployment, do not delete the release: deployed wasm points at its archive through `source_uri`. Ship a new version instead, and use the timelocked `propose_upgrade` or a fresh deploy as above.
