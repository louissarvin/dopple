/**
 * Captures raw simulateTransaction answers for `is_listed` from the live testnet registry into
 * test/registry-sim.json, so the offline tests replay real RPC payloads. Read-only, no keys.
 * Run: bun scripts/capture-registry.ts <listed G address>, taking one the backend reports as listed
 * (GET /v1/poisoners/:address, registry.status "listed").
 */
import { Account, Address, Contract, Keypair, Networks, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import { writeFileSync } from 'node:fs';
import { TESTNET_REGISTRY } from '@doppel/check/errors';
import { TESTNET_RPC } from '../src/registry.ts';

const LISTED = process.argv[2];
if (!LISTED || !StrKey.isValidEd25519PublicKey(LISTED)) throw new Error('usage: bun scripts/capture-registry.ts <listed G address>');
const UNLISTED = 'GDQE7YHNL7L7M664GJXU5VVEIBTYG44O3PHWVZCZJZQ2FDFO4S2XGAFE';

async function simulate(address: string): Promise<unknown> {
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(TESTNET_REGISTRY).call('is_listed', new Address(address).toScVal()))
    .setTimeout(0)
    .build();
  const res = await fetch(TESTNET_RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'simulateTransaction', params: { transaction: tx.toXDR() } }),
  });
  if (!res.ok) throw new Error(`RPC ${res.status}`);
  return res.json();
}

const listedSim = await simulate(LISTED);
if ((listedSim as { result?: { results?: { xdr?: string }[] } }).result?.results?.[0]?.xdr !== 'AAAAAAAAAAE=') {
  throw new Error(`${LISTED} is not listed on ${TESTNET_REGISTRY}`);
}
const out = {
  capturedAt: new Date().toISOString(),
  rpcUrl: TESTNET_RPC,
  registry: TESTNET_REGISTRY,
  listed: { address: LISTED, response: listedSim },
  unlisted: { address: UNLISTED, response: await simulate(UNLISTED) },
};
const path = new URL('../test/registry-sim.json', import.meta.url);
writeFileSync(path, JSON.stringify(out, null, 1) + '\n');
process.stdout.write(`wrote ${path.pathname}\n`);
