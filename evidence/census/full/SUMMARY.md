# Full-coverage victim census (generated)

Generated 2026-12-23T21:22:03.490Z. All funders fully paged. Source: SDF Horizon, public data, read-only. Window: from each funder's first record in Horizon to ledger 66142013 (2026-12-23T04:51:13Z). Horizon elder ledger at start: 59834161 (2025-11-13T19:45:06Z). Prices: CoinGecko /coins/stellar/history, daily 00:00 UTC (same source as research/05).

Reproduce: `bun evidence/census/full/census.ts; bun run census:verify --census evidence/census/full/results.json; bun evidence/census/full/census.ts --summary` (the census is resumable at about 1 Horizon request/s; the verifier exits 2 if any claim fails).

## Data-lake verification

Source: evidence/datalake/verified.json and evidence/datalake/VERIFIED.md (generated 2026-12-24T06:11:06.049Z) by `scripts/verify-losses`, which reads only raw ledger files from the AWS public data lake (no Horizon, RPC or explorer).

- Claims (operations): 43. Verified: 43. Failed: 0. Verified XLM: 96512.7367138.
- **Confirmed losses (counted only if every op verifies in the data lake): 41 events, 43 ops, 96,512.74 XLM, $5741.82.**
  - CONFIRMED-like: 37 events, 39 ops, 90,076.23 XLM, $4677.26.
  - PROBABLE: 4 events, 4 ops, 6,436.51 XLM, $1064.56.
- Not verified: 0.

## Totals (Horizon census, before data-lake verification)

- **Losses (CONFIRMED-like + PROBABLE): 41 events, 43 operations, 96,512.74 XLM, $5,741.82 (2 without price).**
- Strict subset (CONFIRMED-like and the lookalike dusted the sender): 31 events, 87,053.23 XLM.
- UNCLASSIFIED non-ring inbound (not counted as losses): 4 events, 10,229.10 XLM.

### By label

| Group | Events | Ops | XLM | USD |
|---|---|---|---|---|
| CONFIRMED-like | 37 | 39 | 90,076.23 | $4,677.26 (2 without price) |
| PROBABLE | 4 | 4 | 6,436.51 | $1,064.56 |

### By match type (@doppel/check tier)

| Group | Events | Ops | XLM | USD |
|---|---|---|---|---|
| 4+4 or longer (STRONG) | 13 | 15 | 83,124.95 | $3,248.32 (2 without price) |
| suffix-only (SUFFIX) | 28 | 28 | 13,387.79 | $2,493.50 |

### By match length (pre+suf)

| Group | Events | Ops | XLM | USD |
|---|---|---|---|---|
| STRONG 4+4 | 13 | 15 | 83,124.95 | $3,248.32 (2 without price) |
| SUFFIX-only 1+4 | 8 | 8 | 7,689.00 | $1,289.94 |
| SUFFIX-only 2+4 | 9 | 9 | 959.00 | $178.36 |
| SUFFIX-only 2+5 | 1 | 1 | 5.00 | $0.81 |
| SUFFIX-only 3+4 | 9 | 9 | 4,730.79 | $1,023.53 |
| SUFFIX-only 3+5 | 1 | 1 | 4.00 | $0.86 |

### By funder

| Group | Events | Ops | XLM | USD |
|---|---|---|---|---|
| GAVNQYX4KL5W5URJ3TAVOK7CNZY2NCALRRAW2FAEJ3YIUEBFVMRHG5EK | 2 | 3 | 35.00 | $5.24 |
| GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU | 28 | 28 | 13,387.79 | $2,493.50 |
| GCWB3T4MQEGXN6SYLRS35IRQSBA7P5GKYVGXNAJQXM6WIRVIIY6SXDJL | 7 | 7 | 21,025.00 | $3,065.57 |
| GDNHPXSFIZQMJJFBAFWUWG3442AHGI3WEWUYRYXIGMJRHDUQOPHTKLDC | 4 | 5 | 62,064.94 | $177.51 (2 without price) |

### By month (UTC, first op)

| Group | Events | Ops | XLM | USD |
|---|---|---|---|---|
| 2025-11 | 2 | 2 | 61,040.46 | $0.00 (2 without price) |
| 2026-02 | 1 | 2 | 800.00 | $139.46 |
| 2026-04 | 1 | 1 | 5.00 | $0.85 |
| 2026-05 | 3 | 3 | 557.48 | $121.23 |
| 2026-07 | 4 | 4 | 8,112.00 | $1,478.97 |
| 2026-08 | 11 | 11 | 7,599.00 | $1,253.98 |
| 2026-09 | 7 | 7 | 4,797.79 | $1,034.88 |
| 2026-10 | 6 | 6 | 60.00 | $12.01 |
| 2026-11 | 4 | 5 | 7,038.00 | $897.27 |
| 2026-12 | 2 | 2 | 6,503.00 | $803.17 |

## Coverage

| Funder | Fully paged | First record | Last record | Effect pages | Effects | Merge-sized credits (1 to 1.6 XLM) | Flagged credits (>1.6 XLM) | Starts at elder ledger |
|---|---|---|---|---|---|---|---|---|
| GDNHPXSFIZQMJJFBAFWUWG3442AHGI3WEWUYRYXIGMJRHDUQOPHTKLDC | yes | 2025-11-13T19:45:06Z (ledger 59834161) | 2026-12-22T03:41:09Z | 11850 | 2369827 | 1184247 | 6 | yes, history before this is outside Horizon |
| GCWB3T4MQEGXN6SYLRS35IRQSBA7P5GKYVGXNAJQXM6WIRVIIY6SXDJL | yes | 2026-06-10T01:16:44Z (ledger 62959764) | 2026-12-23T04:50:53Z | 15277 | 3055294 | 1527625 | 9 | no, funder starts inside the window |
| GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU | yes | 2026-04-05T17:56:56Z (ledger 61983204) | 2026-12-22T02:44:53Z | 3222 | 644396 | 322043 | 30 | no, funder starts inside the window |
| GAVNQYX4KL5W5URJ3TAVOK7CNZY2NCALRRAW2FAEJ3YIUEBFVMRHG5EK | yes | 2026-10-16T21:32:17Z (ledger 64980111) | 2026-12-09T11:13:34Z | 5335 | 1066840 | 533407 | 5 | no, funder starts inside the window |
| GDBIAH4OY5CPMJPONYEDYF4HWEMRYFWFGSLPCDPHH6L7EDWRCNEETLBO | yes | 2026-12-09T11:10:14Z (ledger 65904672) | 2026-12-09T11:20:44Z | 1 | 135 | 64 | 2 | no, funder starts inside the window |
| GBEUNVZPMNT4VI3KKIWE3IEFEJU2WRNBIW5VM3EHMQN7WC6QPVIWRPWV | yes | 2026-12-09T11:17:19Z (ledger 65904757) | 2026-12-23T04:51:13Z | 1115 | 222931 | 111455 | 0 | no, funder starts inside the window |

Flagged credits that were not merges (direct inflows to a funder): 5. Funder debits of 50 XLM or more: 12. Truncated lifecycles: 0.

## Rules

- **flaggedCredit:** native merge-back credit above 1.6 XLM (normal lifecycles return at most the 1.5 XLM starting balance)
- **lossOp:** inbound native value of at least 1 XLM per operation from a non-ring sender inside the merged lifecycle
- **ring:** the 6 funders, the 12,395 lookalikes from research/05, every merged lookalike seen here, and any account whose first 200 payments show creation by or a merge into a funder
- **twin:** @doppel/check compareAddresses(lookalike, counterparty) is non-null and the counterparty is not ring
- **CONFIRMED-like:** sender paid a twin before the loss (as applied to the 11 research/05 cases; strictConfirmed adds: the lookalike dusted the sender)
- **PROBABLE:** not CONFIRMED-like, sender is hot-wallet-like (tx memo, or 3,000 payments within 30 days), and a twin is a counterparty of an account the lookalike dusted in the 7 days before the loss

## Losses

| # | Data lake | Date (UTC) | Label | Sender | Lookalike | Twin, match | Funder | XLM | USD | Victim tx | Merge tx |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | yes | 2025-11-18 08:04 | CONFIRMED-like (dusted) | GA4CNRLQ...3EIA | GDZHXBFY...NPSC | GDZHDOIT...NPSC 4+4 | GDNHPX | 61,010.46 | - | 1ef6bb30 | 1aebbfe9 |
| 2 | yes | 2025-11-18 08:28 | CONFIRMED-like (dusted) | GA4CNRLQ...3EIA | GC5K2SZ6...II3P | GC5KRB2X...II3P 4+4 | GDNHPX | 30.00 | - | 93fcfcdc | 0b51cb29 |
| 3 | yes | 2026-02-15 17:02 | CONFIRMED-like (dusted) | GABBUVF4...QBAT | GD47CJZD...TJGY | GD47UOGD...TJGY 4+4 | GDNHPX | 800.00 | 139.46 | 6e0fe42e, 220c2684 | 47784e94 |
| 4 | yes | 2026-04-27 23:57 | CONFIRMED-like | GD6322FT...YF2Y | GCDK5KAI...BBWX | GCN53ZLA...BBWX 2+4 | GBC7NM | 5.00 | 0.85 | a1a00637 | 28570205 |
| 5 | yes | 2026-05-01 16:07 | CONFIRMED-like (dusted) | GAG2F2WS...XB5T | GCX6762U...UBTD | GCA7JLP6...UBTD 2+4 | GBC7NM | 33.00 | 5.23 | 300dfbf6 | 7c5c0300 |
| 6 | yes | 2026-05-11 11:15 | PROBABLE | GDIEAV2L...OPSX | GAG2S6V5...XB35 | GAG2TQZM...XB35 4+4 | GDNHPX | 224.48 | 38.05 | a1e87952 | a8a6a38e |
| 7 | yes | 2026-05-30 20:04 | CONFIRMED-like (dusted) | GBA3QTAU...2WPX | GDA4CV23...M7OH | GBLNGR4B...M7OH 1+4 | GBC7NM | 300.00 | 77.95 | 2ea848f9 | 9df0fbef |
| 8 | yes | 2026-07-03 16:39 | CONFIRMED-like (dusted) | GDMPDX2X...5MEO | GCX6762U...UBTD | GCA7JLP6...UBTD 2+4 | GBC7NM | 5.00 | 0.99 | ff1fcdf1 | ee9c4fcd |
| 9 | yes | 2026-07-09 09:01 | CONFIRMED-like (dusted) | GDODKV66...23I4 | GAVGQ5LY...JNL6 | GABFQIK6...JNL6 2+4 | GBC7NM | 500.00 | 90.56 | cf311112 | 2462d6df |
| 10 | yes | 2026-07-20 16:05 | CONFIRMED-like (dusted) | GBXAUHPZ...BVRE | GBHGFHSX...JIWU | GBOVZNBR...JIWU 2+4 | GBC7NM | 200.00 | 37.6 | d8dd2534 | 382d838e |
| 11 | yes | 2026-07-24 10:03 | CONFIRMED-like (dusted) | GAAUYMAY...LHZL | GA4WDZ37...UICZ | GA4WEW6B...UICZ 4+4 | GCWB3T | 7,407.00 | 1349.82 | 8ea01664 | 154ba673 |
| 12 | yes | 2026-08-07 01:24 | CONFIRMED-like (dusted) | GCUHBDEH...F5DL | GC2JR5TK...EUIA | GA4QZRNO...EUIA 1+4 | GBC7NM | 1.00 | 0.16 | 23d2baac | 5af7180e |
| 13 | yes | 2026-08-09 00:18 | PROBABLE | GANZM2JP...O6CC | GC3AK2VM...QVVJ | GAIPNXCV...QVVJ 1+4 | GBC7NM | 3,313.99 | 544.84 | bc9823d0 | 970d2c99 |
| 14 | yes | 2026-08-09 00:20 | PROBABLE | GDUQXQAR...BVW6 | GC3AK2VM...QVVJ | GAIPNXCV...QVVJ 1+4 | GBC7NM | 2,798.04 | 460.02 | d0927ce0 | 970d2c99 |
| 15 | yes | 2026-08-09 23:00 | CONFIRMED-like | GDIBGKRV...L5HE | GCX6762U...UBTD | GCA7JLP6...UBTD 2+4 | GBC7NM | 5.00 | 0.82 | 8a241839 | ae346f35 |
| 16 | yes | 2026-08-10 02:53 | CONFIRMED-like | GB2NZJDB...X6MJ | GCNRUU2J...U5RY | GDQT375J...U5RY 1+4 | GBC7NM | 3.00 | 0.49 | d900b565 | 566dd00c |
| 17 | yes | 2026-08-11 22:34 | CONFIRMED-like | GDIBGKRV...L5HE | GATR4TNT...3D7K | GAEJNNXA...3D7K 2+5 | GBC7NM | 5.00 | 0.81 | 7081d2dc | 2a7d9fe9 |
| 18 | yes | 2026-08-12 18:22 | CONFIRMED-like (dusted) | GCJYFZBG...K22K | GAAPNETR...2Q7F | GDQ5LZIE...2Q7F 1+4 | GBC7NM | 1,253.22 | 202.94 | 47e2a5b4 | f5f8c20a |
| 19 | yes | 2026-08-22 09:41 | CONFIRMED-like (dusted) | GAQF7FF7...LBOP | GBTOV32B...X5NT | GBCUHRFJ...X5NT 2+4 | GBC7NM | 100.00 | 20.18 | d5f3788b | 80f335c1 |
| 20 | yes | 2026-08-22 12:32 | CONFIRMED-like (dusted) | GAQF7FF7...LBOP | GBTOV32B...X5NT | GBCUHRFJ...X5NT 2+4 | GBC7NM | 100.00 | 20.18 | 07a1943b | 42fe7bf1 |
| 21 | yes | 2026-08-29 16:51 | CONFIRMED-like (dusted) | GCDUISWY...HTB6 | GCG6J7HB...HHH5 | GAWMC6B2...HHH5 1+4 | GBC7NM | 15.55 | 2.79 | f32b18d2 | 639367bd |
| 22 | yes | 2026-08-29 22:18 | CONFIRMED-like (dusted) | GCDUISWY...HTB6 | GCG6J7HB...HHH5 | GAWMC6B2...HHH5 1+4 | GBC7NM | 4.20 | 0.75 | ad8f190b | 7eae6a5d |
| 23 | yes | 2026-09-14 18:29 | CONFIRMED-like (dusted) | GDLAWW3Q...DRXW | GAVGQ5LY...JNL6 | GABFQIK6...JNL6 2+4 | GBC7NM | 11.00 | 1.95 | 4412ec2d | 6cfe5504 |
| 24 | yes | 2026-09-17 22:44 | CONFIRMED-like (dusted) | GBWUNNX7...5BCG | GCUBMATL...NJFR | GCUB36LC...NJFR 4+4 | GCWB3T | 100.00 | 18.37 | 6c44569e | bc90e2a8 |
| 25 | yes | 2026-09-19 21:01 | CONFIRMED-like (dusted) | GD7IORY2...JTV6 | GCUNW5Y6...OPFN | GCURF72N...OPFN 3+4 | GBC7NM | 800.00 | 154.48 | 53898d00 | d0f1f6fa |
| 26 | yes | 2026-09-25 06:36 | CONFIRMED-like (dusted) | GDVWC2IV...HUDM | GABNTBJI...F4SL | GABRNO3R...F4SL 3+4 | GBC7NM | 781.79 | 169.99 | 01da7117 | 22f5f8c6 |
| 27 | yes | 2026-09-27 14:30 | PROBABLE | GD55HXSJ...26VZ | GBPWIDLM...Y4TF | GBPNKXOQ...Y4TF 3+4 | GBC7NM | 100.00 | 21.65 | 21957a4d | 6b5e1230 |
| 28 | yes | 2026-09-30 01:28 | CONFIRMED-like | GDIBGKRV...L5HE | GAEFBGMS...3D7K | GAEJNNXA...3D7K 3+4 | GBC7NM | 5.00 | 1.11 | 30ff8294 | ab71d119 |
| 29 | yes | 2026-09-30 16:15 | CONFIRMED-like | GAGERDII...OUYO | GAEFBGMS...3D7K | GAEJNNXA...3D7K 3+4 | GBC7NM | 3,000.00 | 667.33 | e3b033a1 | 2a82e578 |
| 30 | yes | 2026-10-03 03:48 | CONFIRMED-like (dusted) | GDJT5QEM...PLYR | GABZ5OL4...CDRH | GABW4NGF...CDRH 3+5 | GBC7NM | 4.00 | 0.86 | d33f2730 | 00b2143a |
| 31 | yes | 2026-10-05 17:59 | CONFIRMED-like (dusted) | GDMPDX2X...5MEO | GCADNDQT...UBTD | GCA7JLP6...UBTD 3+4 | GBC7NM | 5.00 | 1.12 | 005a8eef | 4adeb7e6 |
| 32 | yes | 2026-10-05 18:01 | CONFIRMED-like (dusted) | GDMPDX2X...5MEO | GCNVJVA3...BBWX | GCN53ZLA...BBWX 3+4 | GBC7NM | 10.00 | 2.24 | 22d45c3e | 00a516a6 |
| 33 | yes | 2026-10-07 05:54 | CONFIRMED-like (dusted) | GDJT5QEM...PLYR | GAEFBGMS...3D7K | GAEJNNXA...3D7K 3+4 | GBC7NM | 4.00 | 0.85 | 3c145225 | ea233f8b |
| 34 | yes | 2026-10-13 16:21 | CONFIRMED-like (dusted) | GCJLI36S...VI4P | GCNVJVA3...BBWX | GCN53ZLA...BBWX 3+4 | GBC7NM | 25.00 | 4.76 | eac27180 | 2cd2fe0c |
| 35 | yes | 2026-10-17 03:33 | CONFIRMED-like (dusted) | GAQTHKPE...KHJJ | GAFQCIVR...WOEC | GAFQBCA4...WOEC 4+4 | GCWB3T | 12.00 | 2.18 | f28e6071 | a27ef7e7 |
| 36 | yes | 2026-11-08 02:24 | CONFIRMED-like (dusted) | GA4JGKBO...OZTF | GDIKGNSQ...FOXG | GDIKMIUV...FOXG 4+4 | GAVNQY | 21.00 | 3.18 | 8b3d085e | d489bf0e |
| 37 | yes | 2026-11-10 02:39 | CONFIRMED-like (dusted) | GA4JGKBO...OZTF | GDIKGNSQ...FOXG | GDIKMIUV...FOXG 4+4 | GAVNQY | 14.00 | 2.06 | ba6ca6f6, 9d36cc0e | 4a700d6b |
| 38 | yes | 2026-11-21 17:56 | CONFIRMED-like (dusted) | GBENZ2QM...NYH6 | GCN5IHFH...BBWX | GCN53ZLA...BBWX 4+4 | GCWB3T | 7,000.00 | 891.66 | 1bdb7f01 | 2764c063 |
| 39 | yes | 2026-11-25 11:50 | CONFIRMED-like (dusted) | GDJOCOHQ...PPSX | GBDZUXVX...DCMC | GBDZ4GYA...DCMC 4+4 | GCWB3T | 3.00 | 0.37 | 7ec309d7 | d843cd4e |
| 40 | yes | 2026-12-02 12:40 | CONFIRMED-like (dusted) | GDJOCOHQ...PPSX | GBDZUXVX...DCMC | GBDZ4GYA...DCMC 4+4 | GCWB3T | 3.00 | 0.37 | 2037a435 | 755ab700 |
| 41 | yes | 2026-12-08 20:24 | CONFIRMED-like (dusted) | GC6FZZTD...4HZY | GB52XPE3...3CFL | GB52T27T...3CFL 4+4 | GCWB3T | 6,500.00 | 802.8 | f7a45415 | 4e49b00a |
