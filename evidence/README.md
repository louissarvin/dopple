<div align="center">

<img src="../web/public/brand/doppel-mark.svg" alt="Doppel" width="96" height="96" />

# Doppel evidence

**How much address poisoning has cost Stellar users, counted from every known funder ring and proven from raw ledgers.**

41 losses, 43 operations, 31 victim wallets and 96,512.74 XLM, from the six funder rings Doppel tracks, over the full window Horizon still serves (2025-11-13 to 2026-12-23). Every operation is re-proven from the AWS public data lake by [`scripts/verify-losses`](../scripts/verify-losses/README.md).

![losses](https://img.shields.io/badge/losses-41%20verified-111111)
![xlm](https://img.shields.io/badge/XLM-96%2C512.74-111111)
![suffix](https://img.shields.io/badge/suffix--only-28%20of%2041-111111)

</div>

## The numbers

From [`census/full/SUMMARY.md`](census/full/SUMMARY.md) (generated 2026-12-23 21:22 UTC) and [`datalake/VERIFIED.md`](datalake/VERIFIED.md) (generated 2026-12-24 06:11 UTC), recomputed from [`census/full/results.json`](census/full/results.json) on 2026-12-24:

| Measure | Value |
|---|---|
| Losses (events / operations) | 41 / 43 |
| Distinct victim wallets | 31 |
| XLM lost | 96,512.7367138 |
| USD at the day's price | $5,741.82, leaving out 2 losses from November 2025 (61,040.46 XLM) that have no price in the source |
| Labels | 37 CONFIRMED-like (the sender paid the real twin before), 4 PROBABLE |
| Matched first 4 and last 4 (STRONG) | 13 losses, 83,124.95 XLM |
| Matched only the last 4 (SUFFIX) | 28 losses, 13,387.79 XLM |
| Lookalike created by the victim's own wallet (`create_account`) | 38 of 41 |
| Minutes from the victim's payment to the ring merging it back | median 17.6 |
| Largest single loss | 61,010.46 XLM on 2025-11-18, to a 4+4 lookalike of ring GDNHPX |
| Data-lake verification | 43 of 43 operations, 0 failed |

By count, most losses went to suffix-only lookalikes, which a first-4-and-last-4 rule misses: it would flag 13 of 41. By value, the STRONG tier dominates because of the single 61,010 XLM loss. Doppel's matcher classifies all 41 (13 STRONG and 28 SUFFIX). All 28 suffix-only losses came from one ring, GBC7NM.

## Scope, and what it does not count

- **Six rings only**: GDNHPX, GCWB3T, GBC7NM, GAVNQY, GDBIAH and GBEUNV. GDBIAH and GBEUNV show no loss in the window. Poisoning by rings we have not identified is not counted, so this is a floor.
- **The Horizon window**: SDF Horizon serves history from ledger 59,834,161 (2025-11-13). Earlier losses are not counted.
- **The loss rule**: inbound native value of at least 1 XLM to a lookalike inside a lifecycle the ring later merged, from a sender outside the ring. Four large inbound payments that fit no label (10,229.10 XLM) are excluded.
- Prices are CoinGecko daily closes at 00:00 UTC.

## Reproduce

```bash
bun evidence/census/full/census.ts           # resumable, read-only, about 1 Horizon request a second
bun evidence/census/full/census.ts --report  # writes results.json and SUMMARY.md
bun run census:verify --census evidence/census/full/results.json
bun evidence/census/full/census.ts --summary # folds the verification into SUMMARY.md
```

The census pages took hours on public Horizon; the verify step takes about 2 minutes. Captured on 2026-12-24 with an empty cache:

```
{"event":"done","claims":55,"verified":55,"failed":0,"xlmVerified":"105823.0187328","amountFromCap67Event":55}
```

55 = the 12 operations of the earlier 11-loss sample plus the 43 census operations.

## Files

| Path | What |
|---|---|
| [`census/full/census.ts`](census/full/census.ts) | The full census: pages every ring funder's effects, rebuilds each lookalike lifecycle, classifies senders |
| [`census/full/results.json`](census/full/results.json), [`SUMMARY.md`](census/full/SUMMARY.md) | Every loss with sender, lookalike, twin, match, ops and merge tx |
| [`datalake/verified.json`](datalake/verified.json), [`VERIFIED.md`](datalake/VERIFIED.md) | Per-claim data-lake checks, object URLs and sha256 |
| [`datalake/claims.research05.json`](datalake/claims.research05.json) | The earlier 11-loss sample (12 ops, 9,310.28 XLM), kept as a second claim set |

## Claims and how to check them

| Claim | Check | Result (2026-12-24) |
|---|---|---|
| 41 losses, 43 ops, 31 victims | `jq -c '[(.losses \| length), ([.losses[].ops[]] \| length), ([.losses[].sender] \| unique \| length)]' evidence/census/full/results.json` | `[41,43,31]` |
| 28 suffix-only, 13 STRONG | `jq -c '[.losses[].match.tier] \| group_by(.) \| map({(.[0]): length}) \| add' evidence/census/full/results.json` | `{"STRONG":13,"SUFFIX":28}` |
| Every op is on mainnet as claimed | `bun run census:verify --census evidence/census/full/results.json` | 55 of 55 verified, census set 43 of 43 |
