import { describe, expect, test } from 'bun:test';
import { Address, Keypair, SorobanDataBuilder, StrKey, xdr } from '@stellar/stellar-sdk';
import { planFootprint, sorobanData } from '../src/footprint.ts';

const C1 = StrKey.encodeContract(Buffer.alloc(32, 1));
const C2 = StrKey.encodeContract(Buffer.alloc(32, 2));

const data = (contract: string, key: xdr.ScVal, durability = xdr.ContractDataDurability.persistent) =>
  xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(contract).toScAddress(), key, durability }));
const nonce = (n: bigint) => data(C1, xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce: n })), xdr.ContractDataDurability.temporary);
const sym = (s: string) => data(C2, xdr.ScVal.scvSymbol(s));
const account = (k: Keypair) => xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(k.publicKey()).xdrAccountId() }));
const id = (k: xdr.LedgerKey) => Buffer.from(k.toXdr()).toString('base64');

function sim(ro: xdr.LedgerKey[], rw: xdr.LedgerKey[], instructions: number, read: number, write: number) {
  return new SorobanDataBuilder().setFootprint(ro, rw).setResources(instructions, read, write).build();
}

describe('planFootprint', () => {
  const dest = Keypair.random();
  const instance = sym('Instance');
  const params = sym('Params');
  const failing = sim([instance], [nonce(1n), account(dest), sym('Balance')], 1_000_000, 2_000, 500);
  const sibling = sim([instance, params, sym('Balance')], [nonce(2n), sym('Fp')], 3_000_000, 5_000, 800);
  const plan = planFootprint({
    failing,
    failingMinFee: 100_000n,
    sibling,
    siblingMinFee: 300_000n,
    extraReadOnly: [sym('Allow'), sym('Threat'), instance],
    siblingNonce: 2n,
  });
  const ro = plan.readOnly.map(id);
  const rw = plan.readWrite.map(id);

  test('drops the sibling nonce and keeps the failing nonce', () => {
    expect(rw).toContain(id(nonce(1n)));
    expect(rw).not.toContain(id(nonce(2n)));
    expect(ro).not.toContain(id(nonce(2n)));
  });

  test('unions both footprints plus the destination keys, deduped', () => {
    for (const k of [instance, params, sym('Allow'), sym('Threat')]) expect(ro).toContain(id(k));
    for (const k of [account(dest), sym('Fp')]) expect(rw).toContain(id(k));
    expect(new Set(ro).size).toBe(ro.length);
    expect(new Set(rw).size).toBe(rw.length);
  });

  test('keeps read-only and read-write disjoint (RW wins)', () => {
    expect(rw).toContain(id(sym('Balance')));
    expect(ro).not.toContain(id(sym('Balance')));
    expect(ro.filter((k) => rw.includes(k))).toEqual([]);
  });

  test('sizes resources per research 05 section 3.2', () => {
    expect(plan.instructions).toBe(6_000_000);
    expect(plan.diskReadBytes).toBe(2_000 + 5_000 + 4096);
    expect(plan.writeBytes).toBe(800 + 1024);
    expect(plan.resourceFee).toBe(800_000n);
  });

  test('builds SorobanTransactionData that round-trips through XDR', () => {
    const d = xdr.SorobanTransactionData.fromXdr(sorobanData(plan).toXdr());
    expect(d.resources.footprint.readOnly.length).toBe(plan.readOnly.length);
    expect(d.resources.footprint.readWrite.length).toBe(plan.readWrite.length);
    expect(d.resources.instructions).toBe(plan.instructions);
    expect(BigInt(d.resourceFee)).toBe(plan.resourceFee);
  });

  test('without a sibling nonce nothing is dropped', () => {
    const p = planFootprint({ failing, failingMinFee: 1n, sibling, siblingMinFee: 1n, extraReadOnly: [] });
    expect(p.readWrite.map(id)).toContain(id(nonce(2n)));
  });
});
