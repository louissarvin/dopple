// Full-coverage victim census: pages every known ring funder's /effects on SDF Horizon,
// flags merge-back credits that carry outside value, rebuilds each lifecycle and classifies senders.
// Run: bun evidence/census/full/census.ts            (resumable; read-only, no keys)
//      bun evidence/census/full/census.ts --report   (writes results.json and SUMMARY.md from state)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { compareAddresses, type LookalikeMatch } from '../../../packages/check/src/index.ts';

const H = 'https://horizon.stellar.org';
const DIR = path.dirname(new URL(import.meta.url).pathname);
const CACHE = path.join(DIR, 'cache');
const STATE = path.join(DIR, 'state.json');
const PROGRESS = path.join(DIR, 'progress.json');
const PRICES = path.join(DIR, 'prices.json');

// Paging order: GDNHPX first, its oldest records are the ones Horizon's rolling window drops next.
const FUNDERS = [
  'GDNHPXSFIZQMJJFBAFWUWG3442AHGI3WEWUYRYXIGMJRHDUQOPHTKLDC',
  'GCWB3T4MQEGXN6SYLRS35IRQSBA7P5GKYVGXNAJQXM6WIRVIIY6SXDJL',
  'GBC7NMD7UZBEEV2ONYQ73X3J6PBOCE57W574F5GIRFM7XX4L6BVGQQLU',
  'GAVNQYX4KL5W5URJ3TAVOK7CNZY2NCALRRAW2FAEJ3YIUEBFVMRHG5EK',
  'GDBIAH4OY5CPMJPONYEDYF4HWEMRYFWFGSLPCDPHH6L7EDWRCNEETLBO',
  'GBEUNVZPMNT4VI3KKIWE3IEFEJU2WRNBIW5VM3EHMQN7WC6QPVIWRPWV',
];
const FSET = new Set(FUNDERS);
// Page estimates from research/05 per-page rates, used only for the ETA.
const EST_PAGES: Record<string, number> = {
  GDNHPX: 12400, GCWB3T: 15800, GBC7NM: 3500, GAVNQY: 5400, GDBIAH: 1, GBEUNV: 1000,
};

const STROOP = 10_000_000n;
const FLAG_CREDIT = 16_000_000n; // 1.6 XLM: normal merge-backs return at most the 1.5 XLM starting balance
const OUTFLOW_MIN = 500_000_000n; // 50 XLM debits are ring seeding, resolved for discovery
const MIN_LOSS_OP = 10_000_000n; // 1 XLM, the smallest create_account; anything below is dust
const LIFECYCLE_PAGES = 30;
const BACK_PAGES = 15; // 3,000 sender payments before the loss, as in research/05
const FWD_PAGES = 3; // 600 after
const DUST_WINDOW_MS = 7 * 86400_000;
const DUST_TARGETS = 8;
const MIN_GAP_MS = 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (o: Record<string, unknown>) => process.stdout.write(JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n');
const toStroops = (s: string): bigint => {
  const [i, f = ''] = s.split('.');
  return BigInt(i!) * STROOP + BigInt((f + '0000000').slice(0, 7));
};
const fmt = (v: bigint): string => {
  const neg = v < 0n;
  const a = neg ? -v : v;
  return `${neg ? '-' : ''}${a / STROOP}.${(a % STROOP).toString().padStart(7, '0')}`;
};
const ledgerOf = (pt: string) => Number(BigInt(pt.split('-')[0]!) >> 32n);
const short = (a: string) => a.slice(0, 6);

const stats = { req: 0, hit: 0, retry: 0, r429: 0, t0: Date.now() };
let lastReq = 0;

function writeAtomic(file: string, data: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', data);
  fs.renameSync(file + '.tmp', file);
}

/** Single sequential Horizon client: at most 1 request/s, honors 429 Retry-After, caches raw bodies gzipped. */
async function getJ(url: string): Promise<any> {
  const h = crypto.createHash('sha1').update(url).digest('hex');
  const key = path.join(CACHE, h.slice(0, 2), h + '.json.gz');
  if (fs.existsSync(key)) {
    stats.hit++;
    return JSON.parse(zlib.gunzipSync(fs.readFileSync(key)).toString());
  }
  for (let a = 0; a < 40; a++) {
    const wait = lastReq + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastReq = Date.now();
    stats.req++;
    try {
      const r = await fetch(url, { headers: { accept: 'application/hal+json' }, signal: AbortSignal.timeout(60_000) });
      if (r.ok) {
        const txt = await r.text();
        const j = JSON.parse(txt);
        writeAtomic(key, zlib.gzipSync(txt));
        return j;
      }
      if (r.status === 404) {
        writeAtomic(key, zlib.gzipSync('null'));
        return null;
      }
      if (r.status === 429) {
        stats.r429++;
        const ra = r.headers.get('retry-after');
        let ms = ra ? (/^\d+$/.test(ra) ? Number(ra) * 1000 : Date.parse(ra) - Date.now()) : NaN;
        if (!Number.isFinite(ms) || ms <= 0) ms = Math.min(60_000 * (a + 1), 600_000);
        log({ ev: '429', retryAfter: ra, sleepMs: ms });
        await sleep(ms);
        continue;
      }
      log({ ev: 'http_error', status: r.status, url });
    } catch (e) {
      log({ ev: 'net_error', msg: String(e), url });
    }
    stats.retry++;
    await sleep(Math.min(2000 * 2 ** Math.min(a, 8), 300_000));
  }
  throw new Error(`giving up after 40 attempts: ${url}`);
}

async function* pages(url: string, max: number): AsyncGenerator<any[]> {
  for (let i = 0; i < max; i++) {
    const j = await getJ(url);
    const recs: any[] = j?._embedded?.records ?? [];
    if (!recs.length) return;
    yield recs;
    if (recs.length < 200) return;
    url = j._links.next.href;
  }
}

interface FState {
  next: string;
  done: boolean;
  pages: number;
  effects: number;
  first: { t: string; ledger: number } | null;
  last: { t: string; ledger: number } | null;
  credits: number;
  debits: number;
  types: Record<string, number>;
  buckets: Record<string, number>;
  creditSum: string;
  months: Record<string, { credits: number; mergeSized: number; debits: number }>;
  flags: number;
}
interface State {
  version: 1;
  startedAt: string;
  endLedger: number;
  endTime: string;
  elderAtStart: number;
  elderAtStartTime: string | null;
  funders: Record<string, FState>;
  cases: Record<string, any>;
  ring: Record<string, boolean>;
}

const KNOWN_LOOKALIKES = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(DIR, '..', 'lookalikes.json'), 'utf8'))));
let state: State;

function save() {
  writeAtomic(STATE, JSON.stringify(state));
}

function bucket(v: bigint): string {
  if (v < 100_000n) return 'lt0.01';
  if (v < STROOP) return '0.01-1';
  if (v <= FLAG_CREDIT) return '1-1.6';
  if (v <= 30_000_000n) return '1.6-3';
  if (v <= 50_000_000n) return '3-5';
  if (v <= 1_000_000_000n) return '5-100';
  return '100+';
}

/** True if `a` is a funder, a known lookalike, or an account created by or merged into a funder. */
async function isRing(a: string): Promise<boolean> {
  if (FSET.has(a) || KNOWN_LOOKALIKES.has(a)) return true;
  if (a in state.ring) return state.ring[a]!;
  const j = await getJ(`${H}/accounts/${a}/payments?order=asc&limit=200`);
  const recs: any[] = j?._embedded?.records ?? [];
  const ring = recs.some(
    (o) =>
      (o.type === 'create_account' && o.account === a && FSET.has(o.funder)) ||
      (o.type === 'account_merge' && o.account === a && FSET.has(o.into)),
  );
  state.ring[a] = ring;
  return ring;
}

/** Native XLM that a payments-endpoint record delivers to `to`, in stroops (0 if none). */
function deliveredTo(o: any, to: string): bigint {
  if ((o.type === 'payment' || o.type.startsWith('path_payment')) && o.to === to && o.from !== to)
    return o.asset_type === 'native' ? toStroops(o.amount) : 0n;
  if (o.type === 'create_account' && o.account === to) return toStroops(o.starting_balance);
  if (o.type === 'invoke_host_function')
    return (o.asset_balance_changes ?? [])
      .filter((c: any) => c.to === to && c.from !== to && c.asset_type === 'native')
      .reduce((s: bigint, c: any) => s + toStroops(c.amount), 0n);
  return 0n;
}
const senderOf = (o: any): string => o.from ?? o.funder ?? (o.asset_balance_changes?.[0]?.from as string) ?? o.source_account;

function counterparties(o: any): string[] {
  const c = [o.to, o.from, o.funder, o.account, o.into];
  for (const b of o.asset_balance_changes ?? []) c.push(b.from, b.to);
  return c.filter((x): x is string => typeof x === 'string' && x.length === 56);
}

function paid(o: any, s: string, c: string): boolean {
  if ((o.type === 'payment' || o.type.startsWith('path_payment')) && o.from === s && o.to === c) return +o.amount >= 0.01;
  if (o.type === 'create_account' && o.funder === s && o.account === c) return true;
  if (o.type === 'invoke_host_function')
    return (o.asset_balance_changes ?? []).some((b: any) => b.from === s && b.to === c && +b.amount >= 0.01);
  return false;
}

const rank = (m: Pick<LookalikeMatch, 'pre' | 'suf'> & { tier: string }) => (m.tier === 'STRONG' ? 1000 : 0) + m.pre + m.suf;

/** Twin evidence from accounts the lookalike dusted in the 7 days up to the loss (research/05 PROBABLE rule). */
async function dustTwins(L: string, S: string, lossPt: string, lossAt: number) {
  const targets = new Map<string, string>();
  outer: for await (const recs of pages(`${H}/accounts/${L}/payments?order=desc&limit=200&cursor=${lossPt}`, 3)) {
    for (const o of recs) {
      if (Date.parse(o.created_at) < lossAt - DUST_WINDOW_MS) break outer;
      if (o.type === 'payment' && o.from === L && o.to !== S && +o.amount < 0.01 && !targets.has(o.to)) targets.set(o.to, o.paging_token);
      if (targets.size >= DUST_TARGETS) break outer;
    }
  }
  const found: Record<string, { pre: number; suf: number; tier: string; via: string[] }> = {};
  for (const [t, pt] of targets) {
    for (const order of ['desc', 'asc']) {
      const j = await getJ(`${H}/accounts/${t}/payments?order=${order}&limit=200&cursor=${pt}`);
      for (const o of j?._embedded?.records ?? [])
        for (const c of counterparties(o)) {
          if (c === L || c === S) continue;
          const m = compareAddresses(L, c);
          if (!m) continue;
          const e = (found[c] ??= { pre: m.pre, suf: m.suf, tier: m.tier, via: [] });
          if (!e.via.includes(t)) e.via.push(t);
        }
    }
  }
  const valid: Record<string, (typeof found)[string]> = {};
  for (const [c, e] of Object.entries(found)) if (!(await isRing(c))) valid[c] = e;
  return { targets: [...targets.keys()], twins: valid };
}

/** Classify one non-ring sender's inbound value into lookalike L, with the research/05 labels. */
async function classify(S: string, L: string, first: { tx: string; pt: string; at: string }) {
  const tx = await getJ(`${H}/transactions/${first.tx}`);
  const memo = tx?.memo ?? null;
  const twins: Record<string, { pre: number; suf: number; tier: string; paidBefore: number; paidAfter: number; recvBefore: number }> = {};
  let dusted = false;
  let nBefore = 0;
  let oldest: string | null = null;
  const visit = (o: any, before: boolean) => {
    for (const c of counterparties(o)) {
      if (c === L || c === S) continue;
      const m = compareAddresses(L, c);
      if (!m) continue;
      const t = (twins[c] ??= { pre: m.pre, suf: m.suf, tier: m.tier, paidBefore: 0, paidAfter: 0, recvBefore: 0 });
      if (paid(o, S, c)) before ? t.paidBefore++ : t.paidAfter++;
      else if (before && paid(o, c, S)) t.recvBefore++;
    }
  };
  for await (const recs of pages(`${H}/accounts/${S}/payments?order=desc&limit=200&cursor=${first.pt}`, BACK_PAGES))
    for (const o of recs) {
      nBefore++;
      oldest = o.created_at;
      visit(o, true);
      if (o.type === 'payment' && o.from === L && o.to === S) dusted = true;
    }
  let nAfter = 0;
  for await (const recs of pages(`${H}/accounts/${S}/payments?order=asc&limit=200&cursor=${first.pt}`, FWD_PAGES))
    for (const o of recs) {
      nAfter++;
      visit(o, false);
    }
  const spanDays = oldest ? (Date.parse(first.at) - Date.parse(oldest)) / 86400_000 : null;
  const hot = memo !== null || (nBefore >= BACK_PAGES * 200 && spanDays !== null && spanDays <= 30);
  const hotReason = memo !== null ? 'memo' : hot ? `${nBefore} payments in ${spanDays!.toFixed(1)} days` : null;

  let best: { address: string; pre: number; suf: number; tier: string } | null = null;
  for (const [c, t] of Object.entries(twins)) {
    if (t.paidBefore === 0 || (await isRing(c))) continue;
    if (!best || rank(t) > rank(best)) best = { address: c, pre: t.pre, suf: t.suf, tier: t.tier };
  }
  const base = { memo, memoType: tx?.memo_type ?? null, hot, hotReason, dusted, scannedBefore: nBefore, scannedBeforeUntil: oldest, scannedAfter: nAfter, twinsSeen: twins };
  if (best) {
    const t = twins[best.address]!;
    return { ...base, label: 'CONFIRMED-like', strict: dusted, twin: best, paidBefore: t.paidBefore, paidAfter: t.paidAfter };
  }
  const dt = await dustTwins(L, S, first.pt, Date.parse(first.at));
  const cand = Object.entries(dt.twins).sort((a, b) => rank(b[1]) - rank(a[1]))[0];
  const twin = cand ? { address: cand[0], pre: cand[1].pre, suf: cand[1].suf, tier: cand[1].tier } : null;
  const label = twin && hot ? 'PROBABLE' : 'UNCLASSIFIED';
  const reason = label === 'PROBABLE' ? null : twin ? 'twin found via dusted accounts but sender is not hot-wallet-like' : 'no twin evidence';
  return { ...base, label, strict: false, twin, dustTargets: dt.targets, dustTwins: dt.twins, reason };
}

/** Rebuild the lifecycle that ended in merge `op` and classify every non-ring sender of value. */
async function mergeCase(F: string, op: any, credit: bigint) {
  const L: string = op.account;
  KNOWN_LOOKALIKES.add(L);
  const lc: any = { kind: 'merge', funder: F, L, mergeOp: op.id, mergeTx: op.transaction_hash, mergeAt: op.created_at, credit: fmt(credit), create: null, truncated: false, events: [], ringInbound: '0.0000000', subDust: '0.0000000' };
  const inbound: { from: string; amt: bigint; tx: string; op: string; pt: string; at: string; type: string }[] = [];
  let done = false;
  let n = 0;
  outer: for await (const recs of pages(`${H}/accounts/${L}/payments?order=desc&limit=200&cursor=${op.paging_token}`, LIFECYCLE_PAGES)) {
    n++;
    for (const o of recs) {
      if (o.type === 'account_merge' && o.account === L) { done = true; break outer; }
      const v = deliveredTo(o, L);
      if (v > 0n) inbound.push({ from: senderOf(o), amt: v, tx: o.transaction_hash, op: o.id, pt: o.paging_token, at: o.created_at, type: o.type });
      if (o.type === 'create_account' && o.account === L) {
        lc.create = { at: o.created_at, by: o.funder, amount: o.starting_balance, tx: o.transaction_hash, byRing: FSET.has(o.funder) };
        done = true;
        break outer;
      }
    }
  }
  lc.truncated = !done && n >= LIFECYCLE_PAGES;
  const bySender = new Map<string, typeof inbound>();
  let ringIn = 0n;
  let subDust = 0n;
  for (const i of inbound) {
    if (FSET.has(i.from)) { ringIn += i.amt; continue; }
    if (i.amt < MIN_LOSS_OP) { subDust += i.amt; continue; }
    (bySender.get(i.from) ?? bySender.set(i.from, []).get(i.from)!).push(i);
  }
  for (const [S, ops] of bySender) {
    if (await isRing(S)) { ringIn += ops.reduce((s, o) => s + o.amt, 0n); continue; }
    ops.sort((a, b) => a.at.localeCompare(b.at));
    const c = await classify(S, L, ops[0]!);
    lc.events.push({
      sender: S,
      amount: fmt(ops.reduce((s, o) => s + o.amt, 0n)),
      ops: ops.map((o) => ({ tx: o.tx, op: o.op, at: o.at, type: o.type, amount: fmt(o.amt) })),
      ...c,
    });
  }
  lc.ringInbound = fmt(ringIn);
  lc.subDust = fmt(subDust);
  return lc;
}

async function resolve(F: string, e: any, kind: 'credit' | 'outflow') {
  const opid = e.paging_token.split('-')[0];
  if (state.cases[opid]) return;
  const op = await getJ(`${H}/operations/${opid}`);
  const amt = toStroops(e.amount);
  let c: any;
  if (kind === 'credit' && op?.type === 'account_merge' && op.into === F) c = await mergeCase(F, op, amt);
  else
    c = {
      kind: kind === 'credit' ? 'direct' : 'outflow', funder: F, type: op?.type ?? null, amount: e.amount, at: e.created_at, tx: op?.transaction_hash ?? null,
      from: op?.from ?? op?.funder ?? op?.source_account ?? null, to: op?.to ?? op?.account ?? op?.into ?? null,
    };
  state.cases[opid] = c;
  if (c.kind === 'merge')
    for (const ev of c.events)
      log({ ev: 'event', label: ev.label, funder: short(F), L: c.L, sender: ev.sender, amount: ev.amount, at: ev.ops[0].at });
}

function newF(F: string): FState {
  return { next: `${H}/accounts/${F}/effects?order=asc&limit=200`, done: false, pages: 0, effects: 0, first: null, last: null, credits: 0, debits: 0, types: {}, buckets: {}, creditSum: '0', months: {}, flags: 0 };
}

function progress() {
  let done = 0, est = 0;
  const per: Record<string, unknown> = {};
  for (const F of FUNDERS) {
    const f = state.funders[F]!;
    const e = Math.max(EST_PAGES[short(F)] ?? 0, f.pages);
    done += f.pages;
    est += f.done ? f.pages : e;
    per[short(F)] = { pages: f.pages, done: f.done, last: f.last?.t ?? null, flags: f.flags };
  }
  const secs = (Date.now() - stats.t0) / 1000;
  const rate = stats.req / Math.max(secs, 1);
  const events = Object.values(state.cases).flatMap((c: any) => c.events ?? []);
  const p = {
    at: new Date().toISOString(), requests: stats.req, cacheHits: stats.hit, retries: stats.retry, r429: stats.r429, reqPerSec: +rate.toFixed(3),
    effectPagesDone: done, effectPagesEst: est, etaHoursEffectsOnly: +((est - done) / Math.max(rate, 0.01) / 3600).toFixed(2),
    cases: Object.keys(state.cases).length, events: events.length,
    byLabel: events.reduce((m: Record<string, number>, e: any) => ((m[e.label] = (m[e.label] ?? 0) + 1), m), {}),
    funders: per,
  };
  writeAtomic(PROGRESS, JSON.stringify(p, null, 1));
  return p;
}

async function run() {
  if (fs.existsSync(STATE)) state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  else {
    const root = await (await fetch(`${H}/`)).json();
    const elder = await (await fetch(`${H}/ledgers/${root.history_elder_ledger}`)).json().catch(() => null);
    const end = await (await fetch(`${H}/ledgers/${root.history_latest_ledger}`)).json();
    state = {
      version: 1, startedAt: new Date().toISOString(), endLedger: root.history_latest_ledger, endTime: end.closed_at,
      elderAtStart: root.history_elder_ledger, elderAtStartTime: elder?.closed_at ?? null, funders: {}, cases: {}, ring: {},
    };
    lastReq = Date.now();
  }
  for (const F of FUNDERS) state.funders[F] ??= newF(F);
  save();
  log({ ev: 'start', endLedger: state.endLedger, endTime: state.endTime, elder: state.elderAtStart, elderTime: state.elderAtStartTime });

  for (const F of FUNDERS) {
    const f = state.funders[F]!;
    while (!f.done) {
      const j = await getJ(f.next);
      const recs: any[] = j?._embedded?.records ?? [];
      const flagged: [any, 'credit' | 'outflow'][] = [];
      let past = false;
      for (const e of recs) {
        const ledger = ledgerOf(e.paging_token);
        if (ledger > state.endLedger) { past = true; break; }
        f.effects++;
        f.first ??= { t: e.created_at, ledger };
        f.last = { t: e.created_at, ledger };
        f.types[e.type] = (f.types[e.type] ?? 0) + 1;
        const mo = e.created_at.slice(0, 7);
        const m = (f.months[mo] ??= { credits: 0, mergeSized: 0, debits: 0 });
        if (e.type === 'account_credited' && e.asset_type === 'native') {
          const v = toStroops(e.amount);
          f.credits++;
          m.credits++;
          const b = bucket(v);
          f.buckets[b] = (f.buckets[b] ?? 0) + 1;
          if (b === '1-1.6') m.mergeSized++;
          f.creditSum = (BigInt(f.creditSum) + v).toString();
          if (v > FLAG_CREDIT) flagged.push([e, 'credit']);
        } else if (e.type === 'account_credited') {
          f.buckets['non-native'] = (f.buckets['non-native'] ?? 0) + 1;
        } else if (e.type === 'account_debited' && e.asset_type === 'native') {
          f.debits++;
          m.debits++;
          if (toStroops(e.amount) >= OUTFLOW_MIN) flagged.push([e, 'outflow']);
        }
      }
      for (const [e, k] of flagged) {
        await resolve(F, e, k);
        if (k === 'credit') f.flags++;
      }
      f.pages++;
      if (past || recs.length < 200) f.done = true;
      else f.next = j._links.next.href;
      save();
      if (f.pages % 25 === 0 || f.done) log({ ev: 'progress', ...progress() });
    }
  }
  log({ ev: 'done', ...progress() });
}

async function price(day: string, cache: Record<string, number | null>): Promise<number | null> {
  if (day in cache) return cache[day]!;
  const [y, m, d] = day.split('-');
  for (let a = 0; a < 5; a++) {
    await sleep(3000);
    try {
      const r = await fetch(`https://api.coingecko.com/api/v3/coins/stellar/history?date=${d}-${m}-${y}&localization=false`, { signal: AbortSignal.timeout(30_000) });
      if (r.ok) {
        const usd = (await r.json())?.market_data?.current_price?.usd ?? null;
        cache[day] = usd;
        writeAtomic(PRICES, JSON.stringify(cache, null, 1));
        return usd;
      }
      if (r.status === 429) await sleep(30_000 * (a + 1));
    } catch {}
  }
  return null;
}

async function report() {
  state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  const prices: Record<string, number | null> = fs.existsSync(PRICES) ? JSON.parse(fs.readFileSync(PRICES, 'utf8')) : {};
  const all: any[] = [];
  const direct: any[] = [];
  const outflows: any[] = [];
  const truncated: string[] = [];
  for (const [opid, c] of Object.entries(state.cases) as [string, any][]) {
    if (c.kind === 'direct') { direct.push({ op: opid, ...c }); continue; }
    if (c.kind === 'outflow') { outflows.push({ op: opid, ...c }); continue; }
    if (c.truncated) truncated.push(c.mergeTx);
    for (const ev of c.events) {
      const at = ev.ops[0].at;
      const day = at.slice(0, 10);
      const usdPx = await price(day, prices);
      all.push({
        label: ev.label, strictConfirmed: ev.label === 'CONFIRMED-like' ? ev.strict : null, date: at, funder: c.funder, lookalike: c.L,
        lookalikeCreatedBy: c.create ? (c.create.byRing ? 'ring' : c.create.by === ev.sender ? 'sender' : 'other') : 'unknown',
        sender: ev.sender, amountXLM: ev.amount, xlmUsd: usdPx, usd: usdPx === null ? null : +(+ev.amount * usdPx).toFixed(2),
        match: ev.twin ? { twin: ev.twin.address, pre: ev.twin.pre, suf: ev.twin.suf, tier: ev.twin.tier } : null,
        ops: ev.ops, mergeTx: c.mergeTx, mergeAt: c.mergeAt, mergeCredit: c.credit,
        minutesToMerge: +((Date.parse(c.mergeAt) - Date.parse(ev.ops.at(-1).at)) / 60000).toFixed(1),
        evidence: { paidBefore: ev.paidBefore ?? 0, paidAfter: ev.paidAfter ?? 0, dusted: ev.dusted, hotWallet: ev.hot, hotReason: ev.hotReason, memo: ev.memo, scannedBefore: ev.scannedBefore, scannedBeforeUntil: ev.scannedBeforeUntil, scannedAfter: ev.scannedAfter, dustTargets: ev.dustTargets ?? null, reason: ev.reason ?? null },
      });
    }
  }
  all.sort((a, b) => a.date.localeCompare(b.date));
  const losses = all.filter((l) => l.label !== 'UNCLASSIFIED');
  const unclassified = all.filter((l) => l.label === 'UNCLASSIFIED');
  const sum = (xs: any[]) => ({ events: xs.length, ops: xs.reduce((s, l) => s + l.ops.length, 0), xlm: fmt(xs.reduce((s, l) => s + toStroops(l.amountXLM), 0n)), usd: +xs.reduce((s, l) => s + (l.usd ?? 0), 0).toFixed(2), usdMissing: xs.filter((l) => l.usd === null).length });
  const group = (xs: any[], k: (l: any) => string) => {
    const m: Record<string, any[]> = {};
    for (const l of xs) (m[k(l)] ??= []).push(l);
    return Object.fromEntries(Object.entries(m).sort().map(([g, v]) => [g, sum(v)]));
  };
  const matchKey = (l: any) => (l.match ? `${l.match.tier === 'STRONG' ? 'STRONG' : 'SUFFIX-only'} ${l.match.pre}+${l.match.suf}` : 'none');
  const coverage = FUNDERS.map((F) => {
    const f = state.funders[F]!;
    return { funder: F, fullyPaged: f.done, pages: f.pages, effects: f.effects, firstRecord: f.first, lastRecord: f.last, credits: f.credits, debits: f.debits, mergeSizedCredits: f.buckets['1-1.6'] ?? 0, creditBuckets: f.buckets, flaggedCredits: f.flags, startsAtElder: !!f.first && f.first.ledger - state.elderAtStart < 20 };
  });
  const totals = {
    losses: sum(losses), byLabel: group(losses, (l) => l.label), strictConfirmed: sum(losses.filter((l) => l.strictConfirmed)),
    byMatch: group(losses, matchKey), byTier: group(losses, (l) => (l.match ? (l.match.tier === 'STRONG' ? '4+4 or longer (STRONG)' : 'suffix-only (SUFFIX)') : 'none')),
    byFunder: group(losses, (l) => l.funder), byMonth: group(losses, (l) => l.date.slice(0, 7)), unclassified: sum(unclassified),
  };
  const out = {
    generatedAt: new Date().toISOString(), complete: FUNDERS.every((F) => state.funders[F]!.done),
    scope: { source: H, funders: FUNDERS, startedAt: state.startedAt, endLedger: state.endLedger, endTime: state.endTime, elderLedgerAtStart: state.elderAtStart, elderTimeAtStart: state.elderAtStartTime, prices: 'CoinGecko /coins/stellar/history, daily 00:00 UTC (same source as research/05)' },
    rules: {
      flaggedCredit: 'native merge-back credit above 1.6 XLM (normal lifecycles return at most the 1.5 XLM starting balance)',
      lossOp: 'inbound native value of at least 1 XLM per operation from a non-ring sender inside the merged lifecycle',
      ring: 'the 6 funders, the 12,395 lookalikes from research/05, every merged lookalike seen here, and any account whose first 200 payments show creation by or a merge into a funder',
      twin: '@doppel/check compareAddresses(lookalike, counterparty) is non-null and the counterparty is not ring',
      'CONFIRMED-like': 'sender paid a twin before the loss (as applied to the 11 research/05 cases; strictConfirmed adds: the lookalike dusted the sender)',
      PROBABLE: 'not CONFIRMED-like, sender is hot-wallet-like (tx memo, or 3,000 payments within 30 days), and a twin is a counterparty of an account the lookalike dusted in the 7 days before the loss',
    },
    coverage, totals, losses, unclassified, directInflowsToFunders: direct, largeFunderOutflows: outflows, truncatedLifecycles: truncated,
  };
  writeAtomic(path.join(DIR, 'results.json'), JSON.stringify(out, null, 1));
  writeAtomic(path.join(DIR, 'SUMMARY.md'), summary(out, loadVerification()));
  return out;
}

const VERIFIED = path.join(DIR, '..', '..', 'datalake', 'verified.json');

/** Data-lake verdicts keyed by Horizon op id, from scripts/verify-losses output for this results.json. */
function loadVerification() {
  if (!fs.existsSync(VERIFIED)) return null;
  const v = JSON.parse(fs.readFileSync(VERIFIED, 'utf8'));
  const res = path.join(DIR, 'results.json');
  const sha = fs.existsSync(res) ? crypto.createHash('sha256').update(fs.readFileSync(res)).digest('hex') : null;
  const input = (v.inputs ?? []).find((i: any) => i.kind === 'census' && i.path.endsWith('census/full/results.json'));
  if (!input) return null;
  const byOp = new Map<string, { verified: boolean; failures: string[]; id: string }>();
  for (const r of v.results ?? []) if (r.input === input.path && r.claim?.opId) byOp.set(r.claim.opId, { verified: r.verified, failures: r.failures ?? [], id: r.id });
  return { generatedAt: v.generatedAt as string, stale: input.sha256 !== sha, byOp, summary: v.summary?.byInput?.[input.path] ?? null };
}

function summary(r: any, ver: ReturnType<typeof loadVerification>): string {
  const t = r.totals;
  const dl = (l: any): boolean | null => {
    if (!ver) return null;
    const vs = l.ops.map((o: any) => ver.byOp.get(o.op));
    return vs.every((x: any) => x?.verified === true);
  };
  const verified = r.losses.filter((l: any) => dl(l) === true);
  const failed = ver ? r.losses.filter((l: any) => dl(l) === false) : [];
  const vsum = (xs: any[]) => `${xs.length} events, ${xs.reduce((s: number, l: any) => s + l.ops.length, 0)} ops, ${xlm(fmt(xs.reduce((s: bigint, l: any) => s + toStroops(l.amountXLM), 0n)))} XLM, $${xs.reduce((s: number, l: any) => s + (l.usd ?? 0), 0).toFixed(2)}`;
  const byLabelV = (lab: string) => vsum(verified.filter((l: any) => l.label === lab));
  const verBlock = !ver
    ? ['## Data-lake verification', '', 'Not run yet. Run `bun run census:verify --census evidence/census/full/results.json`, then `bun evidence/census/full/census.ts --summary`.', '']
    : [
        '## Data-lake verification',
        '',
        `Source: evidence/datalake/verified.json and evidence/datalake/VERIFIED.md (generated ${ver.generatedAt}) by \`scripts/verify-losses\`, which reads only raw ledger files from the AWS public data lake (no Horizon, RPC or explorer).${ver.stale ? ' **WARNING: results.json changed after verification; rerun the verifier.**' : ''}`,
        '',
        ver.summary ? `- Claims (operations): ${ver.summary.claims}. Verified: ${ver.summary.verified}. Failed: ${ver.summary.failed}. Verified XLM: ${ver.summary.xlmVerified}.` : '- No census input in verified.json.',
        `- **Confirmed losses (counted only if every op verifies in the data lake): ${vsum(verified)}.**`,
        `  - CONFIRMED-like: ${byLabelV('CONFIRMED-like')}.`,
        `  - PROBABLE: ${byLabelV('PROBABLE')}.`,
        `- Not verified: ${failed.length}${failed.length ? ` (${failed.map((l: any) => l.ops.map((o: any) => `${o.tx.slice(0, 8)}: ${(ver.byOp.get(o.op)?.failures ?? ['missing']).join('; ')}`).join(', ')).join(' | ')})` : ''}.`,
        '',
      ];
  const usd = (x: any) => `$${x.usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${x.usdMissing ? ` (${x.usdMissing} without price)` : ''}`;
  function xlm(s: string) { return (+s).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  const table = (title: string, g: Record<string, any>) =>
    [`### ${title}`, '', '| Group | Events | Ops | XLM | USD |', '|---|---|---|---|---|', ...Object.entries(g).map(([k, v]) => `| ${k} | ${v.events} | ${v.ops} | ${xlm(v.xlm)} | ${usd(v)} |`), ''].join('\n');
  const cov = r.coverage.map((c: any) =>
    `| ${c.funder} | ${c.fullyPaged ? 'yes' : 'NO (in progress)'} | ${c.firstRecord?.t ?? '-'} (ledger ${c.firstRecord?.ledger ?? '-'}) | ${c.lastRecord?.t ?? '-'} | ${c.pages} | ${c.effects} | ${c.mergeSizedCredits} | ${c.flaggedCredits} | ${c.startsAtElder ? 'yes, history before this is outside Horizon' : 'no, funder starts inside the window'} |`);
  const rows = r.losses.map((l: any, i: number) =>
    `| ${i + 1} | ${dl(l) === null ? '-' : dl(l) ? 'yes' : 'NO'} | ${l.date.slice(0, 16).replace('T', ' ')} | ${l.label}${l.strictConfirmed ? ' (dusted)' : ''} | ${l.sender.slice(0, 8)}...${l.sender.slice(-4)} | ${l.lookalike.slice(0, 8)}...${l.lookalike.slice(-4)} | ${l.match ? `${l.match.twin.slice(0, 8)}...${l.match.twin.slice(-4)} ${l.match.pre}+${l.match.suf}` : '-'} | ${l.funder.slice(0, 6)} | ${xlm(l.amountXLM)} | ${l.usd ?? '-'} | ${l.ops.map((o: any) => o.tx.slice(0, 8)).join(', ')} | ${l.mergeTx.slice(0, 8)} |`);
  return [
    '# Full-coverage victim census (generated)',
    '',
    `Generated ${r.generatedAt}. ${r.complete ? 'All funders fully paged.' : '**PRELIMINARY: paging still in progress.**'} Source: SDF Horizon, public data, read-only. Window: from each funder\'s first record in Horizon to ledger ${r.scope.endLedger} (${r.scope.endTime}). Horizon elder ledger at start: ${r.scope.elderLedgerAtStart} (${r.scope.elderTimeAtStart}). Prices: ${r.scope.prices}.`,
    '',
    'Reproduce: `bun evidence/census/full/census.ts; bun run census:verify --census evidence/census/full/results.json; bun evidence/census/full/census.ts --summary` (the census is resumable at about 1 Horizon request/s; the verifier exits 2 if any claim fails).',
    '',
    ...verBlock,
    '## Totals (Horizon census, before data-lake verification)',
    '',
    `- **Losses (CONFIRMED-like + PROBABLE): ${t.losses.events} events, ${t.losses.ops} operations, ${xlm(t.losses.xlm)} XLM, ${usd(t.losses)}.**`,
    `- Strict subset (CONFIRMED-like and the lookalike dusted the sender): ${t.strictConfirmed.events} events, ${xlm(t.strictConfirmed.xlm)} XLM.`,
    `- UNCLASSIFIED non-ring inbound (not counted as losses): ${t.unclassified.events} events, ${xlm(t.unclassified.xlm)} XLM.`,
    '',
    table('By label', t.byLabel),
    table('By match type (@doppel/check tier)', t.byTier),
    table('By match length (pre+suf)', t.byMatch),
    table('By funder', t.byFunder),
    table('By month (UTC, first op)', t.byMonth),
    '## Coverage',
    '',
    '| Funder | Fully paged | First record | Last record | Effect pages | Effects | Merge-sized credits (1 to 1.6 XLM) | Flagged credits (>1.6 XLM) | Starts at elder ledger |',
    '|---|---|---|---|---|---|---|---|---|',
    ...cov,
    '',
    `Flagged credits that were not merges (direct inflows to a funder): ${r.directInflowsToFunders.length}. Funder debits of 50 XLM or more: ${r.largeFunderOutflows.length}. Truncated lifecycles: ${r.truncatedLifecycles.length}.`,
    '',
    '## Rules',
    '',
    ...Object.entries(r.rules).map(([k, v]) => `- **${k}:** ${v}`),
    '',
    '## Losses',
    '',
    '| # | Data lake | Date (UTC) | Label | Sender | Lookalike | Twin, match | Funder | XLM | USD | Victim tx | Merge tx |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
    // Hand-written spot-checks and caveats live in NOTES.md so regeneration keeps them.
    ...(fs.existsSync(path.join(DIR, 'NOTES.md')) ? [fs.readFileSync(path.join(DIR, 'NOTES.md'), 'utf8')] : []),
  ].join('\n');
}

/** Test hook: classify single merges against a throwaway state. */
export async function testMerge(F: string, mergeTx: string, L: string) {
  state ??= { version: 1, startedAt: '', endLedger: 0, endTime: '', elderAtStart: 0, elderAtStartTime: null, funders: {}, cases: {}, ring: {} };
  const ops = await getJ(`${H}/transactions/${mergeTx}/operations?limit=200`);
  const op = ops._embedded.records.find((o: any) => o.type === 'account_merge' && o.account === L);
  const eff = await getJ(`${H}/transactions/${mergeTx}/effects?limit=200`);
  const cr = eff._embedded.records.find((e: any) => e.type === 'account_credited' && e.account === F);
  return mergeCase(F, op, toStroops(cr.amount));
}

if (import.meta.main) {
  if (process.argv.includes('--summary')) {
    const r = JSON.parse(fs.readFileSync(path.join(DIR, 'results.json'), 'utf8'));
    writeAtomic(path.join(DIR, 'SUMMARY.md'), summary(r, loadVerification()));
    console.log('SUMMARY.md written');
  } else if (process.argv.includes('--report')) {
    const r = await report();
    console.log(JSON.stringify({ complete: r.complete, totals: r.totals }, null, 1));
  } else {
    await run();
    await report();
  }
}
