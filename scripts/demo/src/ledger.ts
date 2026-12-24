import { Address, Keypair, Operation, SorobanDataBuilder, TransactionBuilder, hash, scValToNative, xdr } from '@stellar/stellar-sdk';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PASSPHRASE } from './config.ts';
import { invoke, server, submit, type Landed } from './chain.ts';

export const instanceKey = (contract: string): xdr.LedgerKey =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );

export const codeKey = (wasmHash: Buffer): xdr.LedgerKey => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: wasmHash }));

export async function upload(payer: Keypair, path: string, label: string): Promise<{ wasmHash: Buffer; landed: Landed }> {
  const wasm = readFileSync(path);
  const landed = await invoke(payer, Operation.uploadContractWasm({ wasm }), label);
  return { wasmHash: Buffer.from(hash(wasm)), landed };
}

export async function deploy(payer: Keypair, wasmHash: Buffer, constructorArgs: xdr.ScVal[], label: string): Promise<{ id: string; landed: Landed }> {
  const op = Operation.createCustomContract({ address: new Address(payer.publicKey()), wasmHash, salt: randomBytes(32), constructorArgs });
  const landed = await invoke(payer, op, label);
  if (!landed.returnValue) throw new Error(`${label}: no return value`);
  return { id: String(scValToNative(landed.returnValue)), landed };
}

/** SDK equivalent of `stellar contract extend`: one ExtendFootprintTTL over every key. */
export async function extend(payer: Keypair, keys: xdr.LedgerKey[], ledgers: number, label: string): Promise<Landed> {
  const acct = await server.getAccount(payer.publicKey());
  const tx = new TransactionBuilder(acct, { fee: '100', networkPassphrase: PASSPHRASE })
    .setSorobanData(new SorobanDataBuilder().setReadOnly(keys).build())
    .addOperation(Operation.extendFootprintTtl({ extendTo: ledgers }))
    .setTimeout(120)
    .build();
  const landed = await submit(await server.prepareTransaction(tx), [payer], label);
  if (landed.status !== 'SUCCESS') throw new Error(`${label}: ${landed.status} ${landed.hash}`);
  return landed;
}

export interface EntryRead {
  keyXdr: string;
  liveUntilLedgerSeq: number;
  lastModifiedLedgerSeq: number;
  latestLedger: number;
  val: xdr.LedgerEntryData;
}

export async function readEntry(key: xdr.LedgerKey): Promise<EntryRead | undefined> {
  const res = await server.getLedgerEntries(key);
  const e = res.entries[0];
  if (!e) return undefined;
  if (e.liveUntilLedgerSeq === undefined || e.lastModifiedLedgerSeq === undefined) throw new Error('entry without TTL fields');
  return {
    keyXdr: Buffer.from(key.toXdr()).toString('base64'),
    liveUntilLedgerSeq: e.liveUntilLedgerSeq,
    lastModifiedLedgerSeq: e.lastModifiedLedgerSeq,
    latestLedger: res.latestLedger,
    val: e.val,
  };
}

/** Native value stored in a contract-data entry. */
export function contractDataValue(val: xdr.LedgerEntryData): unknown {
  if (val.type !== 'contractData') throw new Error(`expected contractData, got ${val.type}`);
  return scValToNative(val.contractData.val);
}

/** Wasm hash behind a contract instance, with the instance TTL. */
export async function executableOf(contract: string): Promise<{ wasmHash: string; liveUntilLedgerSeq: number; latestLedger: number }> {
  const e = await readEntry(instanceKey(contract));
  if (!e || e.val.type !== 'contractData') throw new Error(`no instance for ${contract}`);
  const v = e.val.contractData.val;
  if (v.type !== 'scvContractInstance') throw new Error(`${contract}: not an instance`);
  const ex = v.instance.executable;
  if (ex.type !== 'contractExecutableWasm') throw new Error(`${contract}: not a wasm contract`);
  return { wasmHash: Buffer.from(ex.wasmHash.value).toString('hex'), liveUntilLedgerSeq: e.liveUntilLedgerSeq, latestLedger: e.latestLedger };
}
