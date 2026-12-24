<div align="center">

<img src="../../web/public/brand/doppel-mark.svg" alt="Doppel" width="96" height="96" />

# stellar-doppel

**A Stellar CLI plugin that checks a recipient for address poisoning before `stellar token transfer` runs.**

A [Stellar CLI plugin](https://developers.stellar.org/docs/tools/cli/plugins) that checks recipients for address poisoning before a transfer. The CLI itself "does not analyze contract safety, prompt for 2FA, or flag high-risk transactions" ([authority model](https://developers.stellar.org/docs/tools/cli/agent-cli/reference/authority-model)), so agents that run `stellar token transfer` send to whatever address they were given.

![cli](https://img.shields.io/badge/Stellar%20CLI-30.1.0-111111)
![exit](https://img.shields.io/badge/exit%20codes-0%20GO%20%2F%2010%20WARN%20%2F%2020%20BLOCK-111111)
![tests](https://img.shields.io/badge/bun%20test-16%20pass%2C%205%20skip-111111)

</div>

It is not on your `PATH` after `bun install`. Two ways to run it, both checked from a clean shell on 2026-12-24:

```sh
# 1. From the repo root, no build
bun packages/cli/src/main.ts check <dest> --from <sender> --network mainnet --doppel-api http://127.0.0.1:3702

# 2. As a Stellar CLI plugin
cd packages/cli
bun run build                       # dist/stellar-doppel, one self-contained binary
export PATH="$PWD/dist:$PATH"       # or copy it to any directory on PATH
stellar plugin ls                   # lists "doppel"
stellar doppel check <dest> --from <sender> --network mainnet --doppel-api http://127.0.0.1:3702
```

## Commands

```sh
stellar doppel check <dest> [--from <G|C|alias>] [--network testnet|mainnet] [--output text|json|json-formatted]
stellar doppel transfer <stellar token transfer args> [--confirm-warn]
stellar doppel check-xdr <file|-> [--network testnet|mainnet] [--output json]
```

| Exit | Meaning |
|:-|:-|
| 0 | GO |
| 10 | WARN (`transfer` refuses without `--confirm-warn`) |
| 20 | BLOCK (`transfer` always refuses) |
| 1 | the check could not run (Horizon, backend or registry RPC failed); never treated as GO |
| 2 | malformed invocation, unknown alias, or no network |

The checks are the same as `withDoppel` in `@doppel/swk`: the sender's own Horizon payment history (or a Doppel backend with `--doppel-api`), plus the on-chain threat registry's `is_listed` through a free simulation. `transfer` passes every argument except `--confirm-warn` and `--doppel-*` to `stellar token transfer` unchanged and returns its exit code.

JSON output follows the CLI's token family: `{"check": {...}}` on success, `{"error": {"type", "message"}}` on failure, all on stdout.

Doppel flags and env: `--doppel-api` (`DOPPEL_API`), `--doppel-horizon` (`DOPPEL_HORIZON_URL`), `--doppel-rpc-url` (`DOPPEL_RPC_URL`), `--doppel-registry` (`DOPPEL_REGISTRY`). `STELLAR_DOPPEL_STELLAR_BIN` points at a different `stellar` binary.

## Agent skill

[`skills/stellar-doppel/SKILL.md`](skills/stellar-doppel/SKILL.md) teaches agents to run `stellar doppel check` before any transfer and to act on the exit code. It follows the layout of [stellar/stellar-dev-skill](https://github.com/stellar/stellar-dev-skill) (folder name equals `name`).

## Try it

Captured on 2026-12-24 against the local backend (mainnet history), from the repo root:

```
$ bun packages/cli/src/main.ts check GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI \
    --from GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4 \
    --network mainnet --doppel-api http://127.0.0.1:3702
BLOCK  1 recipient(s) on mainnet
  BLOCK GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI  imitates GDEHTVGUPAE6LF2YCREICCI7QIF6MYOYXJELTAZZILFHZS3V3VRUGKNI
        KNOWN_POISONER: Destination is a confirmed address poisoner
        LOOKALIKE: GDEH...GKNI imitates past counterparty GDEH...GKNI (first 4, last 4 chars match)
        DUSTED_SENDER: Destination sent dust to the sender
        DESTINATION_MISSING: Destination account does not exist; poisoners collect create_account sends and merge them away
$ echo $?
20
```

The real address the sender paid (`GDEHTVGU...GKNI`) answers `GO  KNOWN_COUNTERPARTY` with exit 0.

## Key files

| What | Where |
|---|---|
| Commands and exit codes | [cli.ts#L24](src/cli.ts#L24), [cli.ts#L196](src/cli.ts#L196), [cli.ts#L231](src/cli.ts#L231), [cli.ts#L268](src/cli.ts#L268) |
| Argument parsing (passes everything else to `stellar token transfer`) | [args.ts#L161](src/args.ts#L161) |

## Tests

```
$ bun run --filter stellar-doppel test      # captured 2026-12-24
stellar-doppel test:  16 pass
stellar-doppel test:  5 skip
stellar-doppel test:  0 fail
stellar-doppel test: Ran 21 tests across 2 files. [21.66s]
```

The first full-repo run that day failed one test, `malformed invocations exit 2`, on its 5 s timeout while the machine sat at load average 24 (the subprocess was killed, exit 143). It passed on the rerun and in a second full run.


`bun test` runs offline against a stand-in `stellar` and recorded registry answers. `DOPPEL_LIVE=1 bun test` also runs real `stellar` 30.1.0 on testnet with the compiled plugin on `PATH`: a GO transfer that lands, then a lookalike of the paid address refused by `check`, `transfer` and `check-xdr`, and an address the local backend listed. It needs the backend on `127.0.0.1:3702` (or `DOPPEL_API`).

Discovery: `stellar plugin search` lists GitHub repos with the `stellar-cli-plugin` topic, so the topic goes on the repo once it is public.