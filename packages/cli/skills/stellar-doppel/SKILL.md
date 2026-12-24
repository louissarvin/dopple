---
name: stellar-doppel
description: Check a Stellar recipient for address poisoning before sending anything. Use before every `stellar token transfer`, `stellar tx new payment`, or any payment an agent is about to sign, and whenever a destination address came from history, a copied string, a server response or another agent. Runs `stellar doppel check` (GO, WARN or BLOCK) against the sender's own payment history and the on-chain Doppel threat registry.
user-invocable: true
argument-hint: "[destination] [--from identity]"
---

# Doppel: check the recipient before you pay

Address poisoning on Stellar works by sending dust from an address that shares the first and last characters of one you paid before, so it shows up in your history looking familiar. The Stellar CLI signs exactly what it is told: "Standard payments and token transfers never prompt for interactive confirmation" ([authority model](https://developers.stellar.org/docs/tools/cli/agent-cli/reference/authority-model)). The check has to happen in your workflow, before signing.

`stellar doppel` is a CLI plugin (an executable named `stellar-doppel` on `PATH`). Verify it is installed with `stellar plugin ls`.

## The rule

Before any transfer, run:

    stellar doppel check <destination> --from <identity> --network testnet --output json

Then act on the exit code, not on your own reading of the address:

| Exit | Verdict | What to do |
|------|---------|------------|
| `0` | GO | Proceed with the transfer. |
| `10` | WARN | Stop. Show the user `recipients[].reasons` and the `matched` address, and ask. Never confirm on their behalf. |
| `20` | BLOCK | Do not send. Tell the user the destination imitates `matched` or is a listed poisoner. Do not retry with a variation of the address. |
| `1` | check failed | Do not send. Horizon, the backend or the registry RPC was unreachable; retry the check later. |
| `2` | bad invocation | Fix the arguments (unknown alias, missing `--from`, wrong `--network`). |

Never treat a failed or skipped check as GO.

## Prefer `stellar doppel transfer`

It takes exactly the arguments of `stellar token transfer`, runs the check, and only on GO runs the real `stellar token transfer` with your arguments unchanged. Its stdout is then the CLI's own output (`{"tx_hash": ..., "result": null}` with `--output json`).

    stellar doppel transfer --id native --from alice --to <destination> --amount 10000000 --network testnet --output json

- On BLOCK it exits `20` and prints `{"error": {"type": "doppel_blocked", ...}, "check": {...}}`. Nothing is signed.
- On WARN it exits `10` (`doppel_warning`) unless you pass `--confirm-warn`. Only pass it after the user has looked at the warning and said yes.

## Proposals built with `--build-only`

For a payment built without submitting (the CLI's propose-only flow), check every destination in the envelope:

    stellar tx new payment --source-account alice --destination <destination> --amount 10000000 --build-only \
      | stellar doppel check-xdr - --network testnet --output json

It reads payments, path payments, create account, account merge, and contract `transfer`, `transfer_from` and `approve` calls (including nested auth trees), and resolves muxed `M...` addresses.

## Reading the JSON

Success is keyed by the command, like the CLI's read-only token commands:

    {"check": {"verdict": "BLOCK", "network": "testnet", "registry": "C...", "recipients": [
      {"to": "G...", "from": "G...", "verdict": "BLOCK", "variant": "LOOKALIKE", "matched": "G...", "reasons": [...]}]}}

Failures use the token family's envelope: `{"error": {"type": "config" | "invalid_address" | "network" | "decode", "message": "..."}}`. Parse stdout only; do not merge stderr into it.

## Conventions

- Use identities and aliases, as `stellar skill` recommends: `--from alice`, not a secret key. Aliases resolve through `stellar keys address`.
- Pass `--network` explicitly, or set a default with `stellar network use`. The check refuses to guess.
- The registry is checked on testnet by default. On mainnet only the history check runs until a mainnet registry is configured with `--doppel-registry` and `--doppel-rpc-url`.
- `--doppel-api <url>` uses a Doppel backend's `POST /v1/check`, which adds dust, feed and directory signals to the history check.
- A GO is about address poisoning only. It does not mean the recipient is trustworthy or that the amount is right.
