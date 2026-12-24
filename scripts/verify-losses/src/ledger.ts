import { createHash } from 'node:crypto';
import { xdr } from '@stellar/stellar-sdk';
import { sha256Hex } from './datalake.ts';

type ResultMeta = xdr.TransactionResultMeta | xdr.TransactionResultMetaV1;

export interface LedgerView {
  seq: number;
  closeTime: Date;
  protocol: number;
  hash: string;
  previousHash: string;
  /** Each check recomputes a header commitment from the bytes in this file. */
  integrity: { headerHash: boolean; txSetHash: boolean; resultSetHash: boolean };
  envelopes: Map<string, xdr.TransactionEnvelope>;
  results: ResultMeta[];
}

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

export function decodeBatch(raw: Uint8Array): xdr.LedgerCloseMetaBatch {
  return xdr.LedgerCloseMetaBatch.fromXDR(raw);
}

/** Stellar tx hash: sha256(networkId || envelope type || tx), computed from the envelope bytes. */
export function envelopeHash(env: xdr.TransactionEnvelope, passphrase: string): string {
  const networkId = createHash('sha256').update(passphrase).digest();
  const tag = Buffer.alloc(4);
  let body: Uint8Array;
  switch (env.type) {
    case 'envelopeTypeTx':
      tag.writeUInt32BE(2);
      body = env.v1.tx.toXDR();
      break;
    case 'envelopeTypeTxFeeBump':
      tag.writeUInt32BE(5);
      body = env.feeBump.tx.toXDR();
      break;
    case 'envelopeTypeTxV0': {
      // V0 envelopes hash as a V1 Transaction with an ed25519 source.
      const v0 = env.v0.tx;
      tag.writeUInt32BE(2);
      body = new xdr.Transaction({
        sourceAccount: xdr.MuxedAccount.keyTypeEd25519(v0.sourceAccountEd25519.value),
        fee: v0.fee,
        seqNum: v0.seqNum,
        cond: v0.timeBounds ? xdr.Preconditions.precondTime(v0.timeBounds) : xdr.Preconditions.precondNone(),
        memo: v0.memo,
        operations: v0.operations,
        ext: v0.ext,
      }).toXDR();
      break;
    }
  }
  return createHash('sha256').update(Buffer.concat([networkId, tag, body])).digest('hex');
}

function envelopesOf(set: xdr.GeneralizedTransactionSet): xdr.TransactionEnvelope[] {
  const out: xdr.TransactionEnvelope[] = [];
  for (const phase of set.v1TxSet.phases) {
    if (phase.type === 'v0Components') {
      for (const c of phase.v0Components) out.push(...c.txsMaybeDiscountedFee.txs);
    } else {
      for (const stage of phase.parallelTxsComponent.executionStages) for (const cluster of stage) out.push(...cluster);
    }
  }
  return out;
}

/** Opens the single ledger `seq` inside a batch and checks it against its own header. */
export function openLedger(batch: xdr.LedgerCloseMetaBatch, seq: number, passphrase: string): LedgerView {
  if (seq < batch.startSequence || seq > batch.endSequence) throw new Error(`ledger ${seq} not in batch ${batch.startSequence}-${batch.endSequence}`);
  const lcm = batch.ledgerCloseMetas[seq - batch.startSequence];
  if (!lcm) throw new Error(`ledger ${seq} missing from batch`);
  if (lcm.type === 'v0') throw new Error(`ledger ${seq}: LedgerCloseMeta v0 (pre protocol 20) is not supported`);
  const m = lcm.type === 'v1' ? lcm.v1 : lcm.v2;
  const h = m.ledgerHeader;
  if (h.header.ledgerSeq !== seq) throw new Error(`header says ledger ${h.header.ledgerSeq}, expected ${seq}`);

  const results: ResultMeta[] = m.txProcessing;
  const resultSet = new xdr.TransactionResultSet({ results: results.map((r) => r.result) });
  const envelopes = new Map<string, xdr.TransactionEnvelope>();
  for (const env of envelopesOf(m.txSet)) envelopes.set(envelopeHash(env, passphrase), env);

  return {
    seq,
    closeTime: new Date(Number(h.header.scpValue.closeTime) * 1000),
    protocol: h.header.ledgerVersion,
    hash: hex(h.hash.value),
    previousHash: hex(h.header.previousLedgerHash.value),
    integrity: {
      headerHash: sha256Hex(h.header.toXDR()) === hex(h.hash.value),
      txSetHash: sha256Hex(m.txSet.toXDR()) === hex(h.header.scpValue.txSetHash.value),
      resultSetHash: sha256Hex(resultSet.toXDR()) === hex(h.header.txSetResultHash.value),
    },
    envelopes,
    results,
  };
}

export function resultHash(r: ResultMeta): string {
  return hex(r.result.transactionHash.value);
}
