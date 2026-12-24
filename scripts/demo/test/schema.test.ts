import { describe, expect, test } from 'bun:test';
import { Keypair, Networks, StrKey } from '@stellar/stellar-sdk';
import { randomBytes } from 'node:crypto';
import { AnyProofsFile, ProofsFile, ProofsFileV2 } from '../src/schema.ts';

const hex = () => randomBytes(32).toString('hex');
const cid = () => StrKey.encodeContract(randomBytes(32));
const g = () => Keypair.random().publicKey();

function tx(expected: { status: 'SUCCESS' | 'FAILED'; errorCode: number | null }) {
  const hash = hex();
  return { hash, label: 'x', expected, actual: expected, ledger: 6389050, feeCharged: '1000', url: `https://stellar.expert/explorer/testnet/tx/${hash}` };
}

function proof(id: number) {
  const t = tx({ status: 'FAILED', errorCode: 3902 });
  return {
    id,
    title: `proof ${id}`,
    claim: 'claim',
    txHashes: [t.hash],
    txs: [t],
    expected: t.expected,
    contractIds: [cid()],
    wasmHash: hex(),
    url: t.url,
    timestamp: new Date().toISOString(),
  };
}

function file() {
  return {
    version: 3,
    network: 'testnet',
    passphrase: Networks.TESTNET,
    rpcUrl: 'https://soroban-testnet.stellar.org',
    generatedAt: new Date().toISOString(),
    runSeconds: 300,
    totalFeesStroops: '123456',
    versions: { stellarCli: '30.1.0', stellarSdk: '17.5.0', bun: '1.4.4', x402: '2.35.0' },
    contracts: {
      registry: { id: cid(), wasmHash: hex(), delay: 10 },
      policy: { id: cid(), v1WasmHash: hex(), v2WasmHash: hex(), upgradeDelay: 10 },
      ozAccountWasm: hex(),
      verifier: cid(),
      threshold: cid(),
      thresholdWasm: hex(),
      xlmSac: cid(),
    },
    roles: { payer: g(), admin: g(), attestor: g() },
    wallets: { A: cid(), B: cid(), C: cid(), D: cid(), E: cid(), F: cid() },
    installParams: { require_all_signers: false, suffix_rule: true, use_registry: true, strictWallets: ['D'], requireAllSignersWallets: ['F'] },
    addresses: { REAL: { address: g(), label: 'real' } },
    setupTxs: [{ hash: hex(), label: 'setup' }],
    proofs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(proof),
  };
}

describe('ProofsFile', () => {
  test('accepts a well-formed file', () => {
    expect(ProofsFile.safeParse(file()).success).toBe(true);
  });

  test('rejects a tx whose actual result differs from expected', () => {
    const f = file();
    f.proofs[1]!.txs[0]!.actual = { status: 'SUCCESS', errorCode: null };
    expect(ProofsFile.safeParse(f).success).toBe(false);
  });

  test('rejects error codes outside 3901..3918', () => {
    const f = file();
    const t = f.proofs[0]!.txs[0]!;
    t.expected = t.actual = { status: 'FAILED', errorCode: 14 };
    expect(ProofsFile.safeParse(f).success).toBe(false);
  });

  test('rejects malformed hashes and explorer URLs that do not match', () => {
    const bad = file();
    bad.proofs[0]!.txs[0]!.hash = 'ABC';
    expect(ProofsFile.safeParse(bad).success).toBe(false);
    const url = file();
    url.proofs[0]!.txs[0]!.url = `https://stellar.expert/explorer/testnet/tx/${hex()}`;
    expect(ProofsFile.safeParse(url).success).toBe(false);
  });

  test('rejects txHashes out of sync with txs', () => {
    const f = file();
    f.proofs[2]!.txHashes = [hex()];
    expect(ProofsFile.safeParse(f).success).toBe(false);
  });

  test('requires exactly ten proofs with ids 1..10 in order', () => {
    const five = file();
    five.proofs.pop();
    expect(ProofsFile.safeParse(five).success).toBe(false);
    const swapped = file();
    [swapped.proofs[0], swapped.proofs[1]] = [swapped.proofs[1]!, swapped.proofs[0]!];
    expect(ProofsFile.safeParse(swapped).success).toBe(false);
  });

  test('rejects other networks, passphrases and SDK versions', () => {
    expect(ProofsFile.safeParse({ ...file(), network: 'public' }).success).toBe(false);
    expect(ProofsFile.safeParse({ ...file(), passphrase: Networks.PUBLIC }).success).toBe(false);
    expect(ProofsFile.safeParse({ ...file(), passphrase: Networks.STANDALONE }).success).toBe(false);
    expect(ProofsFile.safeParse({ ...file(), network: 'local', passphrase: Networks.STANDALONE }).success).toBe(true);
    const f = file();
    f.versions.stellarSdk = '17.4.0';
    expect(ProofsFile.safeParse(f).success).toBe(false);
  });

  test('accepts the new codes up to #3918 and rejects events from other txs', () => {
    const ok = file();
    const t = ok.proofs[7]!.txs[0]!;
    t.expected = t.actual = { status: 'FAILED', errorCode: 3913 };
    expect(ProofsFile.safeParse(ok).success).toBe(true);
    const ev = file();
    const p = ev.proofs[4]! as ReturnType<typeof proof> & { events?: unknown[] };
    p.events = [{ txHash: hex(), contract: cid(), name: 'upgrade_proposed', data: { eta: 1 } }];
    expect(ProofsFile.safeParse(ev).success).toBe(false);
    p.events = [{ txHash: p.txHashes[0], contract: cid(), name: 'upgrade_proposed', data: { eta: 1 } }];
    expect(ProofsFile.safeParse(ev).success).toBe(true);
  });

  test('rejects a G address where a contract id is required', () => {
    const f = file();
    f.wallets.A = g();
    expect(ProofsFile.safeParse(f).success).toBe(false);
  });

  test('version 2 (archived 579bc7dc run) still parses: 9 proofs, wallets A to D, no install params', () => {
    const { installParams: _drop, ...f } = file();
    const v2 = { ...f, version: 2, proofs: f.proofs.slice(0, 9), wallets: { A: f.wallets.A, B: f.wallets.B, C: f.wallets.C, D: f.wallets.D } };
    expect(ProofsFileV2.safeParse(v2).success).toBe(true);
    expect(AnyProofsFile.safeParse(v2).success).toBe(true);
    expect(ProofsFile.safeParse(v2).success).toBe(false);
    expect(AnyProofsFile.safeParse({ ...v2, version: 1 }).success).toBe(false);
  });
});
