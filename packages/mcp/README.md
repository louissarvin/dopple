<div align="center">

<img src="../../web/public/brand/doppel-mark.svg" alt="Doppel" width="96" height="96" />

# @doppel/mcp

**A read-only MCP server: any MCP agent can ask Doppel whether a Stellar recipient is an address-poisoning lookalike or a listed poisoner before it pays.**

SDF's [Pay for APIs with x402](https://developers.stellar.org/docs/tools/cli/agent-cli/guides/pay-for-apis-x402) guide says there is no policy layer for x402 on Stellar today. An agent that pays from copied history or a 402 `payTo` sends to whatever address it was given. This server gives Claude Code, Codex, Cursor or any other MCP host three tools that answer before the agent signs. It runs the same check as `stellar doppel check` ([`../cli`](../cli/README.md)) through the same library (`@doppel/swk/core` over `@doppel/check`); it does not reimplement detection.

![mcp](https://img.shields.io/badge/%40modelcontextprotocol%2Fserver-2.6.0-111111)
![transport](https://img.shields.io/badge/transport-stdio-111111)
![tests](https://img.shields.io/badge/bun%20test-12%20pass-111111)

</div>

## Tools

All three are read-only (`readOnlyHint: true`, `destructiveHint: false`). Nothing signs a transaction, holds a key or writes on chain. Each returns `structuredContent` (validated against an `outputSchema`) plus a text block with a one-line summary and the fail policy.

| Tool | Input | Answers |
|---|---|---|
| `check_recipient` | `destination`, `sender` (optional), `network`: `mainnet` or `testnet` | `GO`, `WARN` or `BLOCK`, the reason codes per recipient, the past counterparty a lookalike imitates, and a one-line summary |
| `check_transaction_xdr` | `xdr` (base64 envelope), `network` | The same for every recipient in the transaction (payments, path payments, SAC `transfer`, `approve`, claimable balances), for the `--build-only` handoff: build, check, then sign |
| `registry_status` | `address` | Whether the canonical Doppel registry (`CDT4WYV3...COGE`, a testnet contract that lists mainnet poisoners) lists it, and the listing's ledgers |

Addresses are validated by the input schema (G, M, C or W strkeys with a valid checksum); a malformed one comes back as an `isError` result before any lookup.

Where the answer comes from, same as the CLI:
- `DOPPEL_API_URL` set: the Doppel backend's `POST /v1/check` (history, the live feed, dust, directory and the registry, checked server side).
- Not set: the sender's Horizon payment history, plus the registry's `is_listed` on testnet. On mainnet the CLI's local path has no registry default; set `DOPPEL_API_URL` or call `registry_status` to cover listings.
- No `sender`: there is no history to compare with, so only the registry runs. A listed destination is `BLOCK`; anything else is `WARN` with reason `NO_SENDER`, never `GO`.

**Fail policy.** It fails closed, as `stellar doppel check` does (exit 1, "never treated as GO"): if Horizon, the Doppel API or the registry RPC cannot be reached, the result is `isError: true` with `checked: false` and `verdict: null`, and it says so. There is no silent fallback from the API to local data. Every result carries this sentence in `failPolicy` and in its text.

## Add it to an agent

From a clone, after `bun install` at the repo root. Use the absolute path to `packages/mcp/src/main.ts`.

Claude Code (stdio is the default transport):

```bash
claude mcp add doppel -e DOPPEL_API_URL=http://127.0.0.1:3702 -- bun /absolute/path/to/doppler/packages/mcp/src/main.ts
```

Leave out `-e DOPPEL_API_URL=...` to check against Horizon history and the registry without a backend.

Other clients (Cursor `.cursor/mcp.json`, Claude Desktop, and any host that reads the common `mcpServers` shape):

```json
{
  "mcpServers": {
    "doppel": {
      "command": "bun",
      "args": ["/absolute/path/to/doppler/packages/mcp/src/main.ts"],
      "env": { "DOPPEL_API_URL": "http://127.0.0.1:3702" }
    }
  }
}
```

| Env | Default | Effect |
|---|---|---|
| `DOPPEL_API_URL` (or `DOPPEL_API`, the CLI's name) | none | Doppel backend origin; `/v1/check` is appended |
| `DOPPEL_HORIZON_URL` | SDF Horizon for the network | History source when no API is set |
| `DOPPEL_RPC_URL` | `https://soroban-testnet.stellar.org` | Soroban RPC for registry reads |
| `DOPPEL_REGISTRY` | `CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE` | Registry contract |

No variable holds a secret, and none has a secret default.

## Smoke test over stdio, captured 2026-12-25

[`scripts/smoke.ts`](scripts/smoke.ts) spawns `src/main.ts` with the SDK's `StdioClientTransport`, as a host does, lists the tools and calls two of them. Against the local backend, with the example pair from the root README (a mainnet sender and the poisoner that imitates its real counterparty):

```
$ cd packages/mcp
$ DOPPEL_API_URL=http://127.0.0.1:3702 bun scripts/smoke.ts GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4 GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI mainnet
doppel-mcp 0.1.0 on stdio (read-only; Doppel API: http://127.0.0.1:3702)
tools: check_recipient (readOnlyHint=true), check_transaction_xdr (readOnlyHint=true), registry_status (readOnlyHint=true)

check_recipient {"sender":"GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4","destination":"GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI","network":"mainnet"}
{
  "isError": false,
  "structuredContent": {
    "network": "mainnet",
    "source": "doppel-api",
    "registry": null,
    "failPolicy": "Fails closed: if Horizon, the Doppel API or the registry RPC cannot be reached, the result is an error with checked=false, never GO. Do not pay on an error.",
    "checked": true,
    "verdict": "BLOCK",
    "summary": "BLOCK GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI (imitates GDEHTVGUPAE6LF2YCREICCI7QIF6MYOYXJELTAZZILFHZS3V3VRUGKNI): KNOWN_POISONER: Destination is a confirmed address poisoner",
    "recipients": [
      {
        "to": "GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI",
        "from": "GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4",
        "kind": "transfer",
        "op": 0,
        "verdict": "BLOCK",
        "matched": "GDEHTVGUPAE6LF2YCREICCI7QIF6MYOYXJELTAZZILFHZS3V3VRUGKNI",
        "reasons": [
          {
            "code": "KNOWN_POISONER",
            "severity": "BLOCK",
            "message": "Destination is a confirmed address poisoner"
          },
          {
            "code": "LOOKALIKE",
            "severity": "BLOCK",
            "message": "GDEH...GKNI imitates past counterparty GDEH...GKNI (first 4, last 4 chars match)"
          },
          {
            "code": "DUSTED_SENDER",
            "severity": "WARN",
            "message": "Destination sent dust to the sender"
          },
          {
            "code": "DESTINATION_MISSING",
            "severity": "WARN",
            "message": "Destination account does not exist; poisoners collect create_account sends and merge them away"
          }
        ]
      }
    ],
    "error": null
  }
}

registry_status {"address":"GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI"}
{
  "isError": false,
  "structuredContent": {
    "address": "GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI",
    "base": "GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI",
    "registry": "CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE",
    "rpcUrl": "https://soroban-testnet.stellar.org",
    "failPolicy": "Fails closed: if Horizon, the Doppel API or the registry RPC cannot be reached, the result is an error with checked=false, never GO. Do not pay on an error.",
    "checked": true,
    "listed": true,
    "threat": {
      "expires": 6933413,
      "first_seen": 6415013,
      "last_seen": 6415013,
      "variant": 1
    },
    "summary": "LISTED: GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI is a confirmed address poisoner in the Doppel registry until ledger 6933413. Do not pay it.",
    "error": null
  }
}
```

The same sender paying the real twin `GDEHTVGU...GKNI` came back `GO` (`KNOWN_COUNTERPARTY: Sender has transacted with this address before`), and `registry_status` said `NOT LISTED`. With `DOPPEL_API_URL=http://127.0.0.1:9` (nothing listening), `check_recipient` returned `isError: true`, `checked: false`, `verdict: null` and `NOT CHECKED: Doppel could not check every recipient: ECONNREFUSED: Unable to connect. Is the computer able to access the url?`.

## Tests

```
$ bun run --filter @doppel/mcp test      # captured 2026-12-25
@doppel/mcp test:  12 pass
@doppel/mcp test:  0 fail
@doppel/mcp test:  50 expect() calls
```

Offline. Each test links a real SDK `Client` to the server with `InMemoryTransport.createLinkedPair()`, so calls go through the full protocol: tool listing and schemas, argument validation, `structuredContent` validation. The registry is a local Soroban RPC stand-in that answers `is_listed` and `threat`; history is injected. They cover: the three tools' schemas and read-only annotations; a STRONG lookalike (live mainnet pair `GCHJ...MNUC`) as `BLOCK` with the imitated address; the real counterparty as `GO` with the registry consulted on testnet; a listed destination as `BLOCK`; the no-sender path; four malformed inputs rejected before any lookup; an unreachable Doppel API and an unreachable registry RPC as `checked: false` errors; a two-payment envelope with one lookalike as `BLOCK`; a non-envelope string; and `registry_status` listed, unlisted and RPC down.

## Key files

| What | Where |
|---|---|
| Server factory and the three tools | [server.ts#L206](src/server.ts#L206), [server.ts#L216](src/server.ts#L216), [server.ts#L238](src/server.ts#L238), [server.ts#L273](src/server.ts#L273) |
| The CLI's option set and fail policy | [server.ts#L92](src/server.ts#L92), [server.ts#L20](src/server.ts#L20) |
| stdio entry (`doppel-mcp` bin) | [main.ts](src/main.ts) |

## Notes

- Built on the MCP TypeScript SDK v2 (`@modelcontextprotocol/server` 2.6.0, the stable line implementing the 2026-07-28 spec). The single `@modelcontextprotocol/sdk` package is the v1 maintenance line; `serveStdio` also serves older clients from the same factory.
- `bun` runs the TypeScript entry directly; there is no build step and the package is not published to npm.
