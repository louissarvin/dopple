import { join } from 'node:path';
import { ROOT } from '../config.ts';

/** Canonical Doppel testnet deployment (deployments/testnet.json); this run deploys no Doppel contract. */
export const DOPPEL = {
  policy: 'CCK74XVRU4D6YKSYXQW4ZP7MEKPUUQCOM53AVPIJOF3HJ2LKPKH3A5YF',
  policyWasm: 'ac17fb9372f42d1a1260d0353118c5140b3cb37cc9726eacd8cef1a3c546286a',
  registry: 'CDT4WYV32DXYSCIJGKHWXX6LCHFCCJEXWMTFPQU2W4VRNUWHTE7UCOGE',
  registryWasm: 'efd895ee266fb84c9521a70c4bc3a258bc2d21dbf730407fcbc0e4e04b3f0ffc',
} as const;

/**
 * OZ stellar-accounts v0.8.0 spending-limit policy, the shared testnet instance from
 * smart-account-kit docs/deployments-stellar-accounts-0.8-2026-10-25.md. Policies are
 * multi-tenant (state keyed by account and rule), so wallets share one instance.
 */
export const SPENDING_LIMIT = {
  id: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
  wasm: '9bc17db0a804d6c82231a268c43bac1413650ea92cac0022e0d0a3b66ddc8189',
  exceeded: 3221,
} as const;

/** Doppel KnownPoisoner. */
export const KNOWN_POISONER = 3903;

/** Mainnet poisoner listed in the canonical registry until about 2027-01-23 (AGENTS.md example pair). */
export const LISTED_POISONER = 'GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI';

/** 5 XLM per rolling 17,280 ledgers (about one day). */
export const DAILY_BUDGET = 50_000_000n;
export const PERIOD_LEDGERS = 17_280;
export const WALLET_FUNDING = 200_000_000n;

/** Spends 3 + 1.5 = 4.5 XLM, leaving 0.5: the poisoner payment fits the budget, the last one does not. */
export const PAYMENTS = {
  first: 30_000_000n,
  second: 15_000_000n,
  poisoner: 4_000_000n,
  overBudget: 10_000_000n,
} as const;

export const PROOFS_PATH = join(ROOT, 'proofs/agent-wallet.json');

/** Doppel allowlist policy (contracts/doppel-allowlist). `DOPPEL_ALLOWLIST_ID` reuses a deployed instance. */
export const ALLOWLIST = {
  wasmPath: join(ROOT, 'contracts/target/wasm32v1-none/release/doppel_allowlist.wasm'),
  binver: '0.1.0',
  notApproved: 3930,
} as const;

export const ALLOWLIST_PROOFS_PATH = join(ROOT, 'proofs/agent-allowlist.json');
