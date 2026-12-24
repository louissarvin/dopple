import { Asset, Networks } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const ROOT = join(import.meta.dir, '../../..');
/** `DOPPEL_NETWORK=local` targets a stellar/quickstart `--local` node (no testnet XLM spent). */
export const NETWORK: 'testnet' | 'local' = process.env.DOPPEL_NETWORK === 'local' ? 'local' : 'testnet';
export const LOCAL = NETWORK === 'local';
const LOCAL_BASE = process.env.DOPPEL_LOCAL_URL ?? 'http://localhost:8000';
export const PASSPHRASE = LOCAL ? Networks.STANDALONE : Networks.TESTNET;
export const RPC_URL = LOCAL ? `${LOCAL_BASE}/rpc` : 'https://soroban-testnet.stellar.org';
export const FRIENDBOT_URL = LOCAL ? `${LOCAL_BASE}/friendbot` : 'https://friendbot.stellar.org';
export const HORIZON_URL = LOCAL ? LOCAL_BASE : 'https://horizon-testnet.stellar.org';
export const EXPERT_API = 'https://api.stellar.expert/explorer/testnet';
export const X402_FACILITATOR = 'https://x402.org/facilitator';

export const expertTx = (hash: string): string => (LOCAL ? `${RPC_URL}#${hash}` : `https://stellar.expert/explorer/testnet/tx/${hash}`);
export const expertContract = (id: string): string => (LOCAL ? `${RPC_URL}#${id}` : `https://stellar.expert/explorer/testnet/contract/${id}`);

/**
 * Shared OZ v0.8 deployments on testnet; wasm hashes match contracts/doppel-policy/tests/fixtures.
 * Local mode redeploys the same wasm and overwrites the ids (see bootstrap.ts).
 */
export const OZ: { accountWasm: string; verifier: string; verifierWasm: string; threshold: string; thresholdWasm: string } = {
  accountWasm: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  verifier: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
  verifierWasm: '60e8798db610bdaf3370d39ebda56ee1dc2c15ce1c3a9e28b528bfa24a06b477',
  threshold: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
  thresholdWasm: 'f72a11de6e2d5d2495d98fe61e04cd13544e64156a5a3be83ef8c2e403d14a94',
};

/** Install params used for every demo wallet. N7: with true, losing one key of a 1-of-n rule freezes it. */
export const INSTALL = { requireAllSigners: false, suffixRule: true, useRegistry: true } as const;

/** Policy `LEARN_FLOOR`: only SAC transfers of at least this many stroops (0.1 XLM) teach history. */
export const LEARN_FLOOR = 1_000_000n;

/** Expected code when a signer policy is removed from a rule Doppel guards (N1 fix). */
export const N1 = { code: 3910, name: 'NeedsSignerPolicy' } as const;

/** Demo-only timelock (policy upgrade_delay and registry delay; contract minimum 10) so proof 5 fits in one run. Canonical: 17,280. */
export const DEMO_UPGRADE_DELAY = 10;
export const CANONICAL_UPGRADE_DELAY = 17_280;

export const XLM_SAC = Asset.native().contractId(PASSPHRASE);

/** About 31 days of ledgers: keeps demo state alive well past judging (testnet max TTL is 180 days). */
export const EXTEND_LEDGERS = 535_680;

/** Census case 6 (2026-05-11, PROBABLE): the mainnet lookalike a hot wallet paid with no prior history. */
export const CENSUS_CASE6 = {
  date: '2026-05-11',
  sender: 'GDIEAV2LB7K7TTN3F67SR3YOZV4MBAP4W6NMOMPTV5JKFLFYBEACOPSX',
  lookalike: 'GAG2S6V5MZBD72E3Q2E23MZSXKAEXAIH3LQC4HEYQGNZ6VAALCA3XB35',
  twin: 'GAG2TQZMIZMZTFPQZ3ACCSAOMMFLF4ITR53Z4X2WTAI62Z3QSPQ5XB35',
  victimTx: 'a1e87952129b5f8ab239de05eea5c17fc9af3d6cd878290eb27e06b03e5a5acf',
} as const;

/** Registry variant bits, as in backend/src/services/attestation.ts. */
export const VARIANT_STRONG = 1;

const FIXTURES = join(ROOT, 'contracts/doppel-policy/tests/fixtures');
const env = process.env;

/** Wasm paths can be overridden (DOPPEL_*_WASM) to try a candidate build without touching contracts/target. */
export const PATHS = {
  proofs: LOCAL ? join(ROOT, 'proofs/.local/local.json') : join(ROOT, 'proofs/testnet.json'),
  ozAccountWasm: join(FIXTURES, 'oz_account_v080.wasm'),
  verifierWasm: join(FIXTURES, 'ed25519_verifier.wasm'),
  thresholdWasm: join(FIXTURES, 'oz_simple_threshold_v080.wasm'),
  keys: join(ROOT, 'proofs/.keys'),
  contracts: join(ROOT, 'contracts'),
  grind: join(ROOT, 'contracts/tools/grind'),
  registryWasm: env.DOPPEL_REGISTRY_WASM ?? join(ROOT, 'contracts/target/wasm32v1-none/release/doppel_registry.wasm'),
  policyWasm: env.DOPPEL_POLICY_WASM ?? join(ROOT, 'contracts/target/wasm32v1-none/release/doppel_policy.wasm'),
  policyV1Wasm: env.DOPPEL_POLICY_V1_WASM ?? join(ROOT, 'contracts/target/v1/wasm32v1-none/release/doppel_policy.wasm'),
};

export function sdkVersion(): string {
  const pkg = JSON.parse(readFileSync(join(import.meta.dir, '../node_modules/@stellar/stellar-sdk/package.json'), 'utf8'));
  return String(pkg.version);
}
