<div align="center">

<img src="../../web/public/brand/doppel-mark.svg" alt="Doppel" width="96" height="96" />

# @doppel/verify-losses

**Proves each claimed address-poisoning loss from raw mainnet ledger files, with no Horizon, RPC or explorer in the loop.**

A census built from Horizon is only as trustworthy as Horizon. This verifier takes every claimed loss operation (ledger, tx hash, from, to, amount) and checks it against the public Stellar data lake on AWS: it downloads the ledger object, proves the file is internally consistent with its own header, recomputes the transaction hash, and reads the amount from both the operation and its CAP-67 transfer event. A claim counts only if every check passes.

![source](https://img.shields.io/badge/source-AWS%20public%20Stellar%20data%20lake-111111)
![sdk](https://img.shields.io/badge/stellar--sdk-17.5.0-111111)
![tests](https://img.shields.io/badge/bun%20test-23%20pass%2C%201%20skip-111111)

</div>

## Run it

```bash
bun run census:verify --census evidence/census/full/results.json
```

By default it writes `evidence/datalake/VERIFIED.md` and `verified.json` and reuses `evidence/datalake/cache/`. Pass `--out <dir>` to write elsewhere with an empty cache (a fully independent download), or `--offline` to use only the cache. Exit code 2 means a claim failed.

Captured on 2026-12-24 with a fresh output directory, so every ledger came from the network:

```
$ bun run census:verify --census evidence/census/full/results.json --out <scratch dir>
...
{"t":"2026-12-24T08:21:08.240Z","event":"done","claims":55,"verified":55,"failed":0,"xlmVerified":"105823.0187328","amountFromCap67Event":55,"out":"..."}
```

43 ledger objects downloaded (`"fromCache":false` on all 43), about 2 minutes. The 55 claims are the 12 operations of the original 11-loss sample plus the 43 operations of the full census; the census set alone is 43 of 43, 96,512.7367138 XLM.

## What each claim must pass

| Check | How |
|---|---|
| Object key | `<0xFFFFFFFF-partitionStart hex>--<start>-<end>/<0xFFFFFFFF-ledger hex>--<ledger>.xdr.zst`, from the lake's `.config.json` |
| Decode | zstd, then `xdr.LedgerCloseMetaBatch` |
| Ledger header | sha256(LedgerHeader XDR) equals the stored ledger hash |
| Transaction set | sha256(GeneralizedTransactionSet XDR) equals `header.scpValue.txSetHash` |
| Results | sha256 of the TransactionResultSet in apply order equals `header.txSetResultHash` |
| Tx hash | sha256(networkId, envelope type, tx) computed from the envelope equals the claimed hash |
| Success | transaction and operation result codes from the committed result set |
| Transfer | source, destination, asset and amount from the operation body (muxed reduced to base G) |
| Event | the operation's CAP-67 `transfer` event, emitted by the asset's SAC, carries the same from, to, asset and amount |

## Key files

| What | Where |
|---|---|
| Data lake client and object key | [datalake.ts#L85](src/datalake.ts#L85), [datalake.ts#L29](src/datalake.ts#L29) |
| Ledger integrity and tx hash | [ledger.ts#L71](src/ledger.ts#L71), [ledger.ts#L26](src/ledger.ts#L26), [ledger.ts#L101](src/ledger.ts#L101) |
| Per-claim verification | [transfer.ts#L164](src/transfer.ts#L164), [transfer.ts#L113](src/transfer.ts#L113) |
| CLI | [main.ts](src/main.ts) |

## Tests

```
$ bun run --filter @doppel/verify-losses test      # captured 2026-12-24
@doppel/verify-losses test:  23 pass
@doppel/verify-losses test:  1 skip
@doppel/verify-losses test:  0 fail
@doppel/verify-losses test: Ran 24 tests across 2 files. [1279.00ms]
```

Offline against recorded ledger fixtures, including tampered ones that must fail. The skip is the network test (`DATALAKE_LIVE=1`).

## Limits

It proves that each claimed payment happened exactly as claimed. It does not prove that the payment was a poisoning loss: that judgment (the sender paid a real twin before, the lookalike was funded and merged by a known ring) comes from the census rules in [`../../evidence`](../../evidence/README.md).
