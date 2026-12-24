import { SorobanDataBuilder, xdr } from '@stellar/stellar-sdk';

export interface FootprintInput {
  /** Record-mode simulation of the failing call: transfer body + its nonce. */
  failing: xdr.SorobanTransactionData;
  failingMinFee: bigint;
  /** Enforce-mode simulation of a succeeding sibling: the `__check_auth` footprint. */
  sibling: xdr.SorobanTransactionData;
  siblingMinFee: bigint;
  /** Keys the policy reads for the rejected destination before it panics. */
  extraReadOnly: xdr.LedgerKey[];
  /** The sibling's auth nonce, which the failing tx never touches. */
  siblingNonce?: bigint;
}

export interface FootprintPlan {
  readOnly: xdr.LedgerKey[];
  readWrite: xdr.LedgerKey[];
  instructions: number;
  diskReadBytes: number;
  writeBytes: number;
  resourceFee: bigint;
}

const keyId = (k: xdr.LedgerKey): string => Buffer.from(k.toXdr()).toString('base64');

function uniq(keys: xdr.LedgerKey[]): xdr.LedgerKey[] {
  return [...new Map(keys.map((k) => [keyId(k), k])).values()];
}

function isNonce(k: xdr.LedgerKey, nonce: bigint): boolean {
  return k.type === 'contractData' && k.contractData.key.type === 'scvLedgerKeyNonce' && k.contractData.key.nonceKey.nonce === nonce;
}

/**
 * Research 05 section 3.2: union of both footprints minus the sibling nonce, plus the rejected
 * destination's keys, deduped and with RO and RW disjoint. Resources: 2x max instructions,
 * sum of read bytes + 4 KB, max write bytes + 1 KB, 2x the sum of both min resource fees.
 */
export function planFootprint(i: FootprintInput): FootprintPlan {
  const a = i.failing.resources;
  const b = i.sibling.resources;
  const dropSib = (k: xdr.LedgerKey) => i.siblingNonce === undefined || !isNonce(k, i.siblingNonce);
  const readWrite = uniq([...a.footprint.readWrite, ...b.footprint.readWrite].filter(dropSib));
  const rw = new Set(readWrite.map(keyId));
  const readOnly = uniq([...a.footprint.readOnly, ...b.footprint.readOnly, ...i.extraReadOnly])
    .filter(dropSib)
    .filter((k) => !rw.has(keyId(k)));
  return {
    readOnly,
    readWrite,
    instructions: Math.ceil(Math.max(a.instructions, b.instructions) * 2),
    diskReadBytes: a.diskReadBytes + b.diskReadBytes + 4096,
    writeBytes: Math.max(a.writeBytes, b.writeBytes) + 1024,
    resourceFee: (i.failingMinFee + i.siblingMinFee) * 2n,
  };
}

export function sorobanData(p: FootprintPlan): xdr.SorobanTransactionData {
  return new SorobanDataBuilder()
    .setFootprint(p.readOnly, p.readWrite)
    .setResources(p.instructions, p.diskReadBytes, p.writeBytes)
    .setResourceFee(p.resourceFee)
    .build();
}
