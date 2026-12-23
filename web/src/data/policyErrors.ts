// Mirrors POLICY_ERRORS in packages/check/src/contract-errors.ts (the deployed doppel-policy).
export const POLICY_REJECTS = [
  {
    code: 3902,
    name: 'Lookalike',
    note: 'Imitates an address you paid before',
  },
  {
    code: 3907,
    name: 'SuffixLookalike',
    note: 'Ends like an address you paid before',
  },
  { code: 3903, name: 'KnownPoisoner', note: 'Listed in the threat registry' },
  {
    code: 3904,
    name: 'MuxedLookalike',
    note: 'Muxed copy of a different account',
  },
] as const
