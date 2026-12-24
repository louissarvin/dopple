/**
 * Captures real Doppel failures from testnet into test/testnet-errors.json:
 * the demo's FAILED transactions (RPC getTransaction) and live simulations that hit a Doppel error.
 * Run: bun scripts/capture-errors.ts (read-only, no keys).
 */
import { Account, Address, Contract, TransactionBuilder, rpc, type xdr } from '@stellar/stellar-sdk';
import { readFileSync, writeFileSync } from 'node:fs';

const proofs = JSON.parse(readFileSync(new URL('../../../proofs/testnet.json', import.meta.url), 'utf8')) as {
  rpcUrl: string;
  passphrase: string;
  contracts: { registry: { id: string }; policy: { id: string } };
  roles: { payer: string };
  proofs: { txs: { hash: string; actual: { status: string; errorCode: number | null } }[] }[];
};
const server = new rpc.Server(proofs.rpcUrl);
const WANT = [3902, 3903, 3904, 3907];

const txs = proofs.proofs.flatMap((p) => p.txs).filter((t) => t.actual.errorCode && WANT.includes(t.actual.errorCode));
const failed = [];
for (const code of WANT) {
  const t = txs.find((x) => x.actual.errorCode === code);
  if (!t) throw new Error(`no demo tx for #${code}`);
  const raw = await server._getTransaction(t.hash);
  if (raw.status !== 'FAILED') throw new Error(`${t.hash}: expected FAILED, got ${raw.status}`);
  failed.push({
    hash: t.hash,
    errorCode: code,
    status: raw.status,
    ledger: raw.ledger,
    envelopeXdr: raw.envelopeXdr,
    resultXdr: raw.resultXdr,
    diagnosticEventsXdr: raw.diagnosticEventsXdr ?? [],
  });
}

async function simulate(contract: string, method: string, args: xdr.ScVal[] = []) {
  const source = await server.getAccount(proofs.roles.payer);
  const tx = new TransactionBuilder(new Account(source.accountId(), source.sequenceNumber()), {
    fee: '100',
    networkPassphrase: proofs.passphrase,
  })
    .addOperation(new Contract(contract).call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await server._simulateTransaction(tx);
  if (!sim.error) throw new Error(`${contract}.${method}: simulation did not fail`);
  return { contract, method, latestLedger: sim.latestLedger, error: sim.error, events: sim.events ?? [] };
}

// Replaying the #3907 envelope re-runs the policy in simulation; the admin-less calls fail before any auth.
const resim = await server._simulateTransaction(TransactionBuilder.fromXDR(failed[3]!.envelopeXdr!, proofs.passphrase));
const simulations = [
  { contract: proofs.contracts.policy.id, method: 'replay #3907', latestLedger: resim.latestLedger, error: resim.error ?? null, events: resim.events ?? [] },
  await simulate(proofs.contracts.policy.id, 'accept_admin'),
  await simulate(proofs.contracts.registry.id, 'accept_admin'),
  await simulate(proofs.contracts.registry.id, 'revoke', [new Address(proofs.roles.payer).toScVal()]).catch((e: Error) => ({ skipped: e.message })),
];

const out = {
  capturedAt: new Date().toISOString(),
  rpcUrl: proofs.rpcUrl,
  policy: proofs.contracts.policy.id,
  registry: proofs.contracts.registry.id,
  failed,
  simulations,
};
const path = new URL('../test/testnet-errors.json', import.meta.url);
writeFileSync(path, JSON.stringify(out, null, 1) + '\n');
process.stdout.write(`wrote ${path.pathname}: ${failed.length} txs, ${simulations.length} simulations\n`);
