// Loss figures: evidence/census/full/SUMMARY.md ("Data-lake verification") and evidence/datalake/verified.json.
// Full census of the six known funder rings (Horizon, 2025-11-13 to 2026-12-23); each op re-checked against raw
// ledger files by scripts/verify-losses (43 of 43, 96512.7367138 XLM). Victims = distinct senders in results.json losses.
export const VERIFIED_LOSSES = {
  operations: 43,
  verified: 43,
  xlm: '96,512.74',
  losses: 41,
  victims: 31,
  rings: 6,
  suffixOnly: 28,
  strongOnly4x4Catches: 13,
} as const
