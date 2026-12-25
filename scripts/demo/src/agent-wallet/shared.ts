import { StrKey, nativeToScVal, rpc, xdr, type Keypair } from '@stellar/stellar-sdk';
import { server, txFor, type Landed } from '../chain.ts';
import { OZ, expertTx } from '../config.ts';
import { contractErrors } from '../diagnostics.ts';
import { log } from '../log.ts';
import { addr, doppelParams, recordAndSign, thresholdParams, transferOp, type FailedProof, type WalletSigner } from '../wallet.ts';
import { DAILY_BUDGET, DOPPEL, PERIOD_LEDGERS, SPENDING_LIMIT } from './config.ts';
import type { AgentTxT, OutcomeT } from './schema.ts';

export const sym = (s: string) => xdr.ScVal.scvSymbol(s);
export const entry = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: sym(k), val: v });
export const xlm = (stroops: bigint) => `${Number(stroops) / 1e7} XLM`;

/** OZ `SpendingLimitAccountParams`; map keys in symbol order. */
export const spendingLimitParams = (limit: bigint, period: number): xdr.ScVal =>
  xdr.ScVal.scvMap([entry('period_ledgers', xdr.ScVal.scvU32(period)), entry('spending_limit', nativeToScVal(limit, { type: 'i128' }))]);

/** [threshold(1), spending limit, Doppel, ...extra] as `Map<Address, Val>`, sorted by address bytes as the host requires. */
export function agentPolicies(extra: [string, xdr.ScVal][] = []): xdr.ScVal {
  const items: [string, xdr.ScVal][] = [
    [OZ.threshold, thresholdParams(1)],
    [SPENDING_LIMIT.id, spendingLimitParams(DAILY_BUDGET, PERIOD_LEDGERS)],
    [DOPPEL.policy, doppelParams({ strict: false })],
    ...extra,
  ];
  items.sort(([a], [b]) => Buffer.compare(StrKey.decodeContract(a), StrKey.decodeContract(b)));
  return xdr.ScVal.scvMap(items.map(([k, v]) => new xdr.ScMapEntry({ key: addr(k), val: v })));
}

export const OK: OutcomeT = { status: 'SUCCESS', error: null };
export const refused = (contract: string, code: number): OutcomeT => ({ status: 'FAILED', error: { contract, code } });

export function txRec(l: Landed, label: string, expected: OutcomeT, actual: OutcomeT, amount?: bigint): AgentTxT {
  return {
    hash: l.hash,
    label,
    ...(amount !== undefined ? { amount: amount.toString() } : {}),
    expected,
    actual,
    ledger: l.ledger,
    feeCharged: l.feeCharged.toString(),
    url: expertTx(l.hash),
  };
}

/** The refusal as a landed tx: FAILED, with `code` from `contract` in its diagnostic events. */
export function failedRec(f: FailedProof, label: string, contract: string, code: number, amount: bigint): AgentTxT {
  const got = f.errors.find((e) => e.contract === contract);
  if (f.landed.status !== 'FAILED' || got?.code !== code) {
    throw new Error(`${label}: expected FAILED #${code} from ${contract}, got ${f.landed.status} ${JSON.stringify(f.errors)} (${f.landed.hash})`);
  }
  log('proof.failed', { label, hash: f.landed.hash, contract, code });
  return txRec(f.landed, label, refused(contract, code), refused(contract, got.code), amount);
}

/** Signs `amount` to `dest` as the agent and enforce-simulates; requires `code` from `contract`. */
export async function simulateRefusal(payer: Keypair, w: WalletSigner, dest: string, amount: bigint, contract: string, code: number) {
  const build = (auth?: xdr.SorobanAuthorizationEntry[]) => transferOp(w.wallet, dest, amount, auth);
  const { auth } = await recordAndSign(payer, w, build());
  const sim = await server.simulateTransaction(txFor(await server.getAccount(payer.publicKey()), build(auth)));
  if (!rpc.Api.isSimulationError(sim)) throw new Error(`simulation of ${xlm(amount)} to ${dest} was not rejected`);
  const got = contractErrors(sim.events).find((e) => e.contract === contract);
  if (got?.code !== code) throw new Error(`simulation rejected without #${code} from ${contract}: ${sim.error.split('\n')[0]}`);
  log('simulation.rejected', { dest, amount, contract, code });
  return { rejected: true as const, error: { contract, code }, message: sim.error.split('\n')[0] ?? '' };
}
