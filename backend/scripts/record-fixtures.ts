/**
 * Records real mainnet transactions as RPC-shaped JSON fixtures for the decode and detector tests.
 * Usage: bun scripts/record-fixtures.ts   (keyless; Horizon for old txs, RPC for the 7-day window)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FeeBumpTransaction, Keypair, Networks, TransactionBuilder, xdr } from '@stellar/stellar-sdk';

const HORIZON = process.env.HORIZON_URL || 'https://horizon.stellar.org';
const RPC = (process.env.RPC_URLS || 'https://mainnet.sorobanrpc.com').split(',')[0]!.trim();
const OUT = join(import.meta.dir, '..', 'test', 'fixtures');

interface Fixture {
  status: 'SUCCESS' | 'FAILED';
  txHash: string;
  applicationOrder: number;
  feeBump: boolean;
  envelopeXdr: string;
  resultXdr: string;
  events?: { transactionEventsXdr?: string[]; contractEventsXdr?: string[][] };
  ledger: number;
  createdAt: number;
  recordedFrom: string;
  note: string;
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, init);
    if (res.ok) return (await res.json()) as T;
    if (res.status !== 429 && res.status < 500) throw new Error(`HTTP ${res.status} ${url}`);
    await Bun.sleep(1000 * (attempt + 1));
  }
  throw new Error(`gave up on ${url}`);
}

async function rpc<T>(method: string, params: unknown): Promise<T> {
  const body = await getJson<{ result?: T; error?: { message: string } }>(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (body.error) throw new Error(body.error.message);
  return body.result as T;
}

async function fromHorizon(hash: string, note: string): Promise<Fixture> {
  const t = await getJson<{
    hash: string;
    ledger: number;
    created_at: string;
    successful: boolean;
    envelope_xdr: string;
    result_xdr: string;
    fee_bump_transaction?: unknown;
  }>(`${HORIZON}/transactions/${hash}`);
  return {
    status: t.successful ? 'SUCCESS' : 'FAILED',
    txHash: t.hash,
    applicationOrder: 0,
    feeBump: Boolean(t.fee_bump_transaction),
    envelopeXdr: t.envelope_xdr,
    resultXdr: t.result_xdr,
    ledger: t.ledger,
    createdAt: Math.floor(Date.parse(t.created_at) / 1000),
    recordedFrom: 'horizon',
    note,
  };
}

type RpcTx = Omit<Fixture, 'recordedFrom' | 'note'> & { resultMetaXdr?: string };

function strip(t: RpcTx, note: string): Fixture {
  // Result meta is large and unused by the decoder; keep fixtures small and reviewable.
  const { resultMetaXdr: _meta, ...rest } = t;
  return { ...rest, recordedFrom: 'rpc', note };
}

/** Scan recent RPC pages for the first transaction that satisfies `want`. */
async function findRecent(want: (t: RpcTx) => boolean, note: string, maxPages = 400): Promise<Fixture> {
  const health = await rpc<{ latestLedger: number }>('getHealth', {});
  let page = await rpc<{ transactions: RpcTx[]; cursor: string }>('getTransactions', {
    startLedger: health.latestLedger - 2000,
    pagination: { limit: 200 },
    xdrFormat: 'base64',
  });
  for (let i = 0; i < maxPages; i++) {
    const hit = page.transactions.find(want);
    if (hit) return strip(hit, note);
    page = await rpc('getTransactions', { pagination: { cursor: page.cursor, limit: 200 }, xdrFormat: 'base64' });
  }
  throw new Error(`no recent tx for: ${note}`);
}

function ops(t: RpcTx) {
  const parsed = TransactionBuilder.fromXDR(xdr.TransactionEnvelope.fromXDR(t.envelopeXdr, 'base64'), Networks.PUBLIC);
  const tx = parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed;
  return { tx, ops: tx.operations };
}

const isSacTransferInvoke = (t: RpcTx): boolean => {
  if (t.status !== 'SUCCESS') return false;
  return ops(t).ops.some(
    (op, i) =>
      op.type === 'invokeHostFunction' &&
      (t.events?.contractEventsXdr?.[i] ?? []).some((e) => {
        const ev = xdr.ContractEvent.fromXDR(e, 'base64') as unknown as { body: { v0: { topics: xdr.ScVal[] } } };
        const topics = ev.body.v0.topics;
        const first = topics[0] as unknown as { type: string; sym?: Uint8Array | string };
        return topics.length === 4 && first.type === 'scvSymbol' && String(first.sym) === 'transfer';
      })
  );
};

const TRANSFER_TOPIC = 'AAAADwAAAAh0cmFuc2Zlcg==';

interface EventsFixture {
  events: { topic: string[]; value: string }[];
  latestLedger: number;
  cursor: string;
  recordedFrom: string;
  note: string;
}

async function transferEvents(params: Record<string, unknown>, limit: number): Promise<Omit<EventsFixture, 'recordedFrom' | 'note'>> {
  return rpc('getEvents', {
    ...params,
    filters: [{ type: 'contract', topics: [[TRANSFER_TOPIC, '*', '*', '*']] }],
    pagination: { ...(params.pagination as object), limit },
    xdrFormat: 'base64',
  });
}

/** True when a base64 event value is a map carrying to_muxed_id of the given ScVal type. */
function muxedIdType(value: string): string | null {
  const v = xdr.ScVal.fromXDR(value, 'base64') as unknown as { type: string; map?: { key: { sym?: unknown }; val: { type: string } }[] };
  if (v.type !== 'scvMap' || !v.map) return null;
  const entry = v.map.find((e) => String(e.key.sym) === 'to_muxed_id');
  return entry ? entry.val.type : null;
}

async function recordEvents(): Promise<Record<string, EventsFixture>> {
  const out: Record<string, EventsFixture> = {};
  // D3 real payment (ledger 66106285) and its dust (66106289) as the stream saw them; endLedger is exclusive.
  const d3 = await transferEvents({ startLedger: 66106285, endLedger: 66106290 }, 10_000);
  out.events_d3 = { ...d3, recordedFrom: 'rpc getEvents', note: 'All SAC transfer events of ledgers 66106285-66106289 (D3)' };

  // A recent page that shows the memo encodings: string (MEMO_TEXT), u64 (MEMO_ID or muxed), bytes (hash).
  const health = await rpc<{ latestLedger: number }>('getHealth', {});
  let page = await transferEvents({ startLedger: health.latestLedger - 3000 }, 500);
  for (let i = 0; i < 40; i++) {
    const types = new Set(page.events.map((e) => muxedIdType(e.value)));
    if (types.has('scvString') && types.has('scvU64')) break;
    page = await transferEvents({ pagination: { cursor: page.cursor } }, 500);
  }
  out.events_live = { ...page, recordedFrom: 'rpc getEvents', note: 'Recent 500-event page with text and id memos' };
  return out;
}

/** The deployment smoke-test `report` on testnet, for the Reported event parser. */
async function recordRegistryReport(): Promise<void> {
  const res = await getJson<{ result?: Record<string, unknown> }>('https://soroban-testnet.stellar.org', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getTransaction',
      params: { hash: 'f7ada9c4415007a844677fcdfd8ac5ca828a2fe1d8fc33e96dd6ac7bdd52fe9c', xdrFormat: 'base64' },
    }),
  });
  const { resultMetaXdr: _meta, ...rest } = res.result ?? {};
  if (rest.status !== 'SUCCESS') throw new Error('testnet smoke report not found (7-day RPC window)');
  writeFileSync(join(OUT, 'registry_report_testnet.json'), `${JSON.stringify({ ...rest, recordedFrom: 'testnet rpc', note: 'report([GBC7NM], 120960, 1)' }, null, 2)}\n`);
  console.log('registry_report_testnet: recorded');
}

/** Real Stellar Expert directory answers and mainnet account facts for the vetting (hold) rules. */
async function recordVetting(): Promise<void> {
  const directory: Record<string, unknown> = {};
  const addresses = {
    hostileFunder: 'GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU',
    exchange: 'GCVEON7LARMBNCCJCYLXO4FNFENL6R74NWCC2V6YZN5Z6L5W4GUZDMWC',
    lookalike: 'GCHJOT7PXE3B2FMVTRDKP5Y2U2FQ4K3ZH22PK5K5XVYNG63TANE4MNUC',
    issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    wallet: 'GDQE7YHNL7L7M664GJXU5VVEIBTYG44O3PHWVZCZJZQ2FDFO4S2XGAFE',
  };
  for (const [label, a] of Object.entries(addresses)) {
    const res = await fetch(`https://api.stellar.expert/explorer/directory/${a}`);
    directory[label] = { address: a, status: res.status, body: res.status === 200 ? await res.json() : null };
  }
  const accounts: Record<string, unknown> = {};
  for (const label of ['issuer', 'wallet', 'lookalike'] as const) {
    const a = addresses[label];
    const key = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(a).xdrAccountId() })).toXDR('base64');
    const r = await rpc<{ entries: { xdr: string }[] | null }>('getLedgerEntries', { keys: [key] });
    accounts[label] = { address: a, entryXdr: r.entries?.[0]?.xdr ?? null };
  }
  writeFileSync(join(OUT, 'vetting.json'), `${JSON.stringify({ recordedFrom: 'api.stellar.expert + mainnet rpc', directory, accounts }, null, 2)}\n`);
  console.log('vetting: recorded');
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const fixtures: Record<string, Fixture> = {};

  // D3: Mercado Bitcoin wallet pays the real address; 20 s later the 4+4 lookalike dusts it.
  fixtures.d3_real = await fromHorizon(
    '09722731acc261c85daf812c548a45bdd910bd8fbc641609d44953c1708ce9ef',
    'D3 real payment 399.99 XLM'
  );
  fixtures.d3_dust = await fromHorizon(
    '070184d49fb386d4e696a7ca932eef78827e4365151002246fe9ceb8bde83e77',
    'D3 lookalike dust 0.001 XLM, 20 s later'
  );
  // D4: deposit to Coinbase with text memo, two lookalikes copy the memo as id and as text.
  fixtures.d4_real = await fromHorizon(
    '0a3515f59a41532a8c147a253b2ebd97bfbbc7ec4aec0da937f644a77973f251',
    'D4 deposit with text memo 586987697'
  );
  fixtures.d4_dust_id = await fromHorizon(
    'ed9691c57c8a07ba8979df606ebaa4162ca8c97deeae475e869093180b1dd4cb',
    'D4 lookalike dust with memo id copy, +10 s'
  );
  fixtures.d4_dust_text = await fromHorizon(
    '0962ae5c20a266226a771062eaaaa40255761c0a1f1de4b14f45de57a70b069e',
    'D4 lookalike dust with memo text copy, +40 s'
  );
  // Census loss #8 full lifecycle: victim pays twin, funder GBC7NM creates the suffix lookalike, it dusts and merges.
  fixtures.loss8_real = await fromHorizon(
    '390c25e97ee0f1be8b8248f7d3a8f8b57006accdc61b9e474a10f0df2fa9b93f',
    'Census loss #8: victim pays the real twin 100 XLM'
  );
  fixtures.loss8_fund = await fromHorizon(
    '656ebe62e2dc357922673b6d61a8b5aded40cde5a623c7f789a4dc01f966ce13',
    'Census loss #8: funder GBC7NM creates the lookalike with 1.01 XLM, +12 s'
  );
  fixtures.loss8_dust = await fromHorizon(
    'cb6939989329b9e48ca5ff2943ebe3f49f52db3f33adb8cbf8a1af91a6113cef',
    'Census loss #8: lookalike dusts the victim 0.001 XLM, +23 s'
  );
  fixtures.loss8_recycle = await fromHorizon(
    '118791e9077267654afeb8b0eef9b07ff2ff26919522f329302ab04432ebf6c8',
    'Census loss #8: lookalike merges back to the funder, +28 s'
  );
  // Census loss #8: victim create_account into the nonexistent suffix lookalike, then merge-back to GBC7NM.
  fixtures.loss8_create = await fromHorizon(
    'd5f3788bd02a0bd1e2071d1994d0d0c944a2b7378a131e8f288819dde4ee2b08',
    'Census loss #8: victim creates lookalike with 100 XLM'
  );
  fixtures.loss8_merge = await fromHorizon(
    '80f335c1460239a8a86571245a6fe8e761bcc8427b7fb0b27dcb1441db445f7e',
    'Census loss #8 merge-back to funder 22 s later'
  );

  fixtures.path_payment = await findRecent(
    (t) => t.status === 'SUCCESS' && ops(t).ops.some((o) => o.type === 'pathPaymentStrictSend' && o.destination !== (o.source ?? ops(t).tx.source)),
    'path payment strict send to a third party'
  );
  fixtures.fee_bump = await findRecent(
    (t) => t.status === 'SUCCESS' && t.feeBump && ops(t).ops.some((o) => o.type === 'payment'),
    'fee-bumped payment'
  );
  fixtures.memo_hash = await findRecent(
    (t) => t.status === 'SUCCESS' && ops(t).tx.memo.type === 'hash' && ops(t).ops.some((o) => o.type === 'payment'),
    'payment with a hash memo'
  );
  fixtures.failed = await findRecent(
    (t) => t.status === 'FAILED' && ops(t).ops.some((o) => o.type === 'payment'),
    'failed payment transaction'
  );
  fixtures.sac_transfer = await findRecent(isSacTransferInvoke, 'Soroban call with SAC transfer events');
  // Muxed destinations are rare (0 in a 600-tx sample), so this search is best effort.
  try {
    fixtures.muxed = await findRecent(
      (t) => t.status === 'SUCCESS' && ops(t).ops.some((o) => o.type === 'payment' && o.destination.startsWith('M')),
      'payment to a muxed M destination',
      Number(process.env.MUXED_MAX_PAGES || 600)
    );
  } catch (err) {
    console.warn(`muxed fixture not found: ${(err as Error).message}`);
  }

  await recordVetting();
  await recordRegistryReport();
  for (const [name, f] of Object.entries(await recordEvents())) {
    // Compact: event pages are large and only read by tests.
    writeFileSync(join(OUT, `${name}.json`), `${JSON.stringify(f)}\n`);
    console.log(`${name}: ${f.events.length} events, latest ledger ${f.latestLedger}`);
  }
  for (const [name, f] of Object.entries(fixtures)) {
    writeFileSync(join(OUT, `${name}.json`), `${JSON.stringify(f, null, 2)}\n`);
    console.log(`${name}: ${f.txHash} ledger ${f.ledger} (${f.recordedFrom})`);
  }
}

await main();
