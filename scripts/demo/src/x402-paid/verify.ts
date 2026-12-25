import { Asset, Networks } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { fail, log } from '../log.ts';
import { settledTransfer } from './horizon.ts';
import { X402_PAID_PROOFS_PATH, X402PaidFile } from './schema.ts';

/** Keyless check of proofs/x402-paid-api.json against testnet Horizon: the settlement paid Doppel exactly what it asked. */
export async function verifyX402Paid(path = X402_PAID_PROOFS_PATH): Promise<string[]> {
  const file = X402PaidFile.parse(JSON.parse(readFileSync(path, 'utf8')));
  const mismatches: string[] = [];
  const r = file.requirement;
  const s = file.settlement;
  if (r.asset !== Asset.native().contractId(Networks.TESTNET)) mismatches.push(`requirement asset ${r.asset} is not the testnet native SAC`);
  if (file.hook.payTo !== r.payTo) mismatches.push(`hook checked ${file.hook.payTo}, requirement pays ${r.payTo}`);

  const o = await settledTransfer(s.hash);
  if (!o.successful) mismatches.push(`${s.hash}: not successful`);
  if (o.ledger !== s.ledger) mismatches.push(`${s.hash}: ledger ${o.ledger}, recorded ${s.ledger}`);
  if (o.from !== file.payer) mismatches.push(`${s.hash}: transfer from ${o.from}, recorded payer ${file.payer}`);
  if (o.to !== r.payTo) mismatches.push(`${s.hash}: transfer to ${o.to}, requirement payTo ${r.payTo}`);
  if (o.assetType !== 'native') mismatches.push(`${s.hash}: asset ${o.assetType}, expected native`);
  if (o.stroops !== r.amount || o.stroops !== s.amount) mismatches.push(`${s.hash}: moved ${o.stroops}, requirement ${r.amount}, recorded ${s.amount}`);
  if (o.feeSource !== s.feeSource) mismatches.push(`${s.hash}: fee source ${o.feeSource}, recorded ${s.feeSource}`);
  // The exact scheme has the facilitator submit and sponsor fees; the payer only signs an auth entry.
  if (o.feeSource === file.payer) mismatches.push(`${s.hash}: the payer paid the fee, so no facilitator settled it`);

  log('x402Paid.verify.tx', { hash: s.hash, ledger: o.ledger, from: o.from, to: o.to, stroops: o.stroops, feeSource: o.feeSource, ok: mismatches.length === 0 });
  log('x402Paid.verify.done', { txs: 1, mismatches });
  return mismatches;
}

if (import.meta.main) {
  verifyX402Paid(process.argv[2])
    .then((m) => {
      if (m.length) fail('x402Paid.verify.mismatch', new Error(`${m.length} mismatch(es): ${m.join('; ')}`));
    })
    .catch((e) => fail('x402Paid.verify.failed', e));
}
