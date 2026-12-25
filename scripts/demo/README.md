<div align="center">

<img src="../../web/public/brand/doppel-mark.svg" alt="Doppel" width="96" height="96" />

# @doppel/demo

**Deploys fresh Doppel contracts and OZ smart wallets, lands every proof on chain, and re-checks the result without keys.**

`demo` grinds real lookalikes, deploys a demo registry and policy, creates six OZ v0.8 wallets with [threshold(1), Doppel], makes each wallet try the payments the policy must refuse, and writes the outcome to a proofs file. `verify` reads that file back from the network and exits non-zero on any mismatch. The current results are in [`../../proofs`](../../proofs/README.md).

![network](https://img.shields.io/badge/network-testnet%20or%20local%20quickstart-111111)
![tests](https://img.shields.io/badge/bun%20test-38%20pass-111111)

</div>

| Command (repo root) | Network | Spends | Output |
|---|---|---|---|
| `bun run verify` | testnet | nothing, no keys | exit code (checks `proofs/testnet.json`, then `proofs/agent-wallet.json` and `proofs/agent-allowlist.json`) |
| `bun run --filter @doppel/demo agent-allowlist` | testnet | friendbot funds; deploys a new allowlist instance; the recorded run paid 0.242 XLM and took 68 s | `proofs/agent-allowlist.json` |
| `bun run --filter @doppel/demo agent-wallet` | testnet | friendbot funds; the recorded run paid 0.198 XLM in fees and took 88 s | `proofs/agent-wallet.json`, see [`src/agent-wallet`](src/agent-wallet/README.md) |
| `bun run demo` | testnet | friendbot funds; the recorded run paid 12.13 XLM in fees and took 437 s | `proofs/testnet.json` |
| `bun run demo:local` | local quickstart | nothing | `proofs/.local/local.json` |
| `bun run verify:local` | local quickstart | nothing | exit code |

## Verify, captured 2026-12-24

```
$ bun run verify
...
@doppel/demo verify: {"t":"2026-12-24T08:18:42.169Z","event":"verify.done","txs":37,"mismatches":[],"fallbacks":[]}
@doppel/demo verify: Exited with code 0
```

Since 2026-12-24 15:12 UTC the same command also checks the agent wallet proofs and prints a second summary line before exiting: `{"event":"agentWallet.verify.done","txs":5,"mismatches":[],"fallbacks":[]}`. Since 2026-12-25 it prints a third, for the on-chain allowlist: `{"event":"agentAllowlist.verify.done","txs":7,"mismatches":[],"fallbacks":[]}`.

## Tests

```
$ bun run --filter @doppel/demo test      # captured 2026-12-24
@doppel/demo test:  38 pass
@doppel/demo test:  0 fail
@doppel/demo test: Ran 38 tests across 4 files. [760.00ms]
```

They cover the proofs-file schema, the claims each proof states, diagnostic-event decoding and the footprint planner.

## Key files

| What | Where |
|---|---|
| Demo flow | [demo.ts#L111](src/demo.ts#L111) |
| Keyless verifier | [verify.ts#L20](src/verify.ts#L20), [verify.ts#L70](src/verify.ts#L70) |
| OZ wallet deploy with [threshold, Doppel] and Doppel install params | [wallet.ts#L62](src/wallet.ts#L62), [wallet.ts#L40](src/wallet.ts#L40) |
| Landing a refused payment as a FAILED tx (own fee payer, hand-built footprint) | [wallet.ts#L213](src/wallet.ts#L213), [footprint.ts#L40](src/footprint.ts#L40) |
| `#39xx` from diagnostic events | [diagnostics.ts#L46](src/diagnostics.ts#L46) |
| x402 abort before signing (proof 4) | [x402.ts#L32](src/x402.ts#L32) |

## Local runs

`bun run demo:local` starts `stellar/quickstart --local` in Docker, capped at 2 CPUs (`DOPPEL_LOCAL_CPUS` overrides), runs the demo and verify against it, and **always stops the node when it finishes**, including on failure or Ctrl-C. With the cap the node needs about 3 minutes to come up; the whole run takes about 8 minutes.

The node is heavy (it used 300 to 1,300% CPU uncapped and starved the backend indexer in the shared Docker VM). Don't leave it running. If you start it by hand for debugging (`bun run --filter @doppel/demo local:up`, then `verify:local`), stop it afterwards:

```bash
bun run --filter @doppel/demo local:down   # docker stop doppel-quickstart
```

With the backend indexer busy, a 2-CPU quickstart cannot keep closing ledgers (RPC reports "latency since last known ledger closed is too high") and the run times out after 10 minutes, then stops the node. Run local proofs when the indexer is idle. `bun src/local.ts --keep` leaves the node up for a follow-up `verify:local`; stop it the same way.

## Notes

- Keys for each run go to `proofs/.keys/<run>/` (mode 0600, gitignored). Nothing prints secrets.
- `--build` rebuilds the contracts first; by default the artifacts in `contracts/target` are used. `DOPPEL_POLICY_WASM`, `DOPPEL_POLICY_V1_WASM` and `DOPPEL_REGISTRY_WASM` point at other builds.
- The policy `upgrade_delay` and registry `delay` are 10 ledgers in the demo (the contract minimum). Canonical deployments use 17,280.
- The 4+4 lookalike is a labeled birthday pair (about 2^16 keys), not the cost of hitting a fixed target. The suffix-only lookalike is ground against a fixed address.
