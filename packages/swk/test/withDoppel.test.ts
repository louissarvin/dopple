import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { Account, Asset, Keypair, Memo, Operation, TransactionBuilder, nativeToScVal } from '@stellar/stellar-sdk';
import { HanaModule } from '@creit.tech/stellar-wallets-kit/modules/hana';
import { StellarWalletsKit } from '@creit.tech/stellar-wallets-kit';
import { defaultModules } from '@creit.tech/stellar-wallets-kit/modules/utils';
import type { ModuleInterface } from '@creit.tech/stellar-wallets-kit/types';
import { muxAddress, checkRecipient } from '@doppel/check';
import { LISTED, REG, rpcHits, setRpcDown } from './rpc-stub.ts';
import { readFileSync } from 'node:fs';
import { TESTNET_REGISTRY } from '@doppel/check/errors';
import {
  DoppelBlockedError,
  DoppelCheckError,
  DoppelContractError,
  DoppelWarningDeclinedError,
  decodeTransfers,
  horizonHistory,
  withDoppel,
  type DoppelFinding,
} from '../src/index.ts';
import {
  D3_FAKE,
  D3_REAL,
  FRESH,
  HISTORY,
  LOSS8_FAKE,
  LOSS8_REAL,
  NETWORK,
  SAC,
  addr,
  build,
  pay,
  routerSwap,
  sacTransfer,
  user,
} from './fixtures.ts';

// Hana's extension transport (window.hanaWallet.stellar) is the only wallet stub; it signs for real.
// The listener, postMessage and fetch members let defaultModules() construct headless.
const calls: { signTransaction: number; signMessage: number } = { signTransaction: 0, signMessage: 0 };
(globalThis as { window?: unknown }).window = {
  fetch: globalThis.fetch,
  location: { origin: 'http://localhost' },
  addEventListener() {},
  removeEventListener() {},
  postMessage() {},
  hanaWallet: {
    stellar: {
      getPublicKey: async () => user.publicKey(),
      signTransaction: async ({ xdr, networkPassphrase }: { xdr: string; networkPassphrase: string }) => {
        calls.signTransaction++;
        const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase);
        tx.sign(user);
        return tx.toXDR();
      },
      signMessage: async ({ message }: { message: string }) => {
        calls.signMessage++;
        return Buffer.from(user.sign(Buffer.from(message))).toString('base64');
      },
      signAuthEntry: async ({ xdr }: { xdr: string }) => xdr,
    },
  },
};
afterAll(() => {
  delete (globalThis as { window?: unknown }).window;
});
beforeEach(() => {
  calls.signTransaction = 0;
  calls.signMessage = 0;
});

const history = () => HISTORY;
const opts = { networkPassphrase: NETWORK, address: user.publicKey() };
const guarded = (o: Parameters<typeof withDoppel>[1] = { history }) => withDoppel(new HanaModule(), { registry: REG, ...o });

async function blocked(p: Promise<unknown>): Promise<DoppelBlockedError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(err).toBeInstanceOf(DoppelBlockedError);
  return err as DoppelBlockedError;
}

function signed(xdr: string): number {
  return TransactionBuilder.fromXDR(xdr, NETWORK).signatures.length;
}

describe('withDoppel signTransaction', () => {
  test('blocks a STRONG lookalike payment and never reaches the wallet', async () => {
    const err = await blocked(guarded().signTransaction(build([pay(D3_FAKE)]).toXDR(), opts));
    expect(err.code).toBe('DOPPEL_BLOCKED');
    expect(err.recipient).toBe(D3_FAKE);
    expect(err.matched).toBe(D3_REAL);
    expect(err.variant).toBe('LOOKALIKE');
    expect(err.sender).toBe(user.publicKey());
    expect(err.finding.kind).toBe('payment');
    expect(calls.signTransaction).toBe(0);
  });

  test('passes a legitimate payment through to the wallet, which signs it', async () => {
    const res = await guarded().signTransaction(build([pay(D3_REAL), pay(FRESH)]).toXDR(), opts);
    expect(calls.signTransaction).toBe(1);
    expect(signed(res.signedTxXdr)).toBe(1);
    expect(res.signerAddress).toBe(user.publicKey());
  });

  test('blocks a muxed lookalike (M address of the fake, any id)', async () => {
    const m = muxAddress(D3_FAKE, 586987697n);
    const err = await blocked(guarded().signTransaction(build([pay(m)]).toXDR(), opts));
    expect(err.recipient).toBe(m);
    expect(err.matched).toBe(D3_REAL);
    expect(calls.signTransaction).toBe(0);
  });

  test('a muxed address of a known counterparty passes', async () => {
    await guarded().signTransaction(build([pay(muxAddress(D3_REAL, 7n))]).toXDR(), opts);
    expect(calls.signTransaction).toBe(1);
  });

  test('blocks path payments, strict send and strict receive', async () => {
    const send = Operation.pathPaymentStrictSend({
      sendAsset: Asset.native(),
      sendAmount: '5',
      destination: D3_FAKE,
      destAsset: Asset.native(),
      destMin: '1',
    });
    const receive = Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: '5',
      destination: D3_FAKE,
      destAsset: Asset.native(),
      destAmount: '1',
    });
    expect((await blocked(guarded().signTransaction(build([send]).toXDR(), opts))).finding.kind).toBe('pathPaymentStrictSend');
    expect((await blocked(guarded().signTransaction(build([receive]).toXDR(), opts))).finding.kind).toBe('pathPaymentStrictReceive');
    expect(calls.signTransaction).toBe(0);
  });

  test('blocks createAccount and accountMerge to a lookalike', async () => {
    const create = Operation.createAccount({ destination: D3_FAKE, startingBalance: '1' });
    const merge = Operation.accountMerge({ destination: D3_FAKE });
    expect((await blocked(guarded().signTransaction(build([create]).toXDR(), opts))).finding.kind).toBe('createAccount');
    expect((await blocked(guarded().signTransaction(build([merge]).toXDR(), opts))).finding.kind).toBe('accountMerge');
    expect(calls.signTransaction).toBe(0);
  });

  test('blocks an invokeHostFunction SAC transfer to a lookalike (arg 1)', async () => {
    const err = await blocked(guarded().signTransaction(build([sacTransfer(user.publicKey(), D3_FAKE)]).toXDR(), opts));
    expect(err.finding.kind).toBe('transfer');
    expect(err.recipient).toBe(D3_FAKE);
    expect(calls.signTransaction).toBe(0);
  });

  test('blocks a SAC approve whose spender is a lookalike', async () => {
    const op = Operation.invokeContractFunction({
      contract: SAC,
      function: 'approve',
      args: [addr(user.publicKey()), addr(D3_FAKE), nativeToScVal(1n, { type: 'i128' }), nativeToScVal(1000, { type: 'u32' })],
    });
    const err = await blocked(guarded().signTransaction(build([op]).toXDR(), opts));
    expect(err.finding.kind).toBe('approve');
    expect(err.recipient).toBe(D3_FAKE);
  });

  test('blocks a nested transfer found only in the auth tree of a router call', async () => {
    const err = await blocked(guarded().signTransaction(build([routerSwap(D3_FAKE)]).toXDR(), opts));
    expect(err.finding.kind).toBe('transfer');
    expect(calls.signTransaction).toBe(0);
    await guarded().signTransaction(build([routerSwap(D3_REAL)]).toXDR(), opts);
    expect(calls.signTransaction).toBe(1);
  });

  test('checks the inner transaction of a fee bump', async () => {
    const feeSource = Keypair.random();
    const bump = (inner: ReturnType<typeof build>) =>
      TransactionBuilder.buildFeeBumpTransaction(feeSource, '200', inner, NETWORK).toXDR();
    const err = await blocked(guarded().signTransaction(bump(build([pay(D3_FAKE)])), opts));
    expect(err.recipient).toBe(D3_FAKE);
    expect(calls.signTransaction).toBe(0);
    const res = await guarded().signTransaction(bump(build([pay(D3_REAL)])), opts);
    expect(calls.signTransaction).toBe(1);
    expect(TransactionBuilder.fromXDR(res.signedTxXdr, NETWORK).signatures.length).toBe(1);
  });

  test('uses the op source, not the tx source, as the sender whose history is checked', async () => {
    const seen: string[] = [];
    const other = Keypair.random().publicKey();
    const op = Operation.payment({ destination: D3_FAKE, asset: Asset.native(), amount: '1', source: other });
    const err = await blocked(
      guarded({
        history: (s) => {
          seen.push(s);
          return HISTORY;
        },
      }).signTransaction(build([op]).toXDR(), opts)
    );
    expect(err.sender).toBe(other);
    expect(seen).toEqual([other]);
  });
});

describe('WARN and failure handling', () => {
  test('a suffix-only lookalike WARNs; onWarn true continues', async () => {
    const warned: DoppelFinding[] = [];
    await guarded({
      history,
      onWarn: (w) => {
        warned.push(w);
        return true;
      },
    }).signTransaction(build([pay(LOSS8_FAKE)]).toXDR(), opts);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatchObject({ recipient: LOSS8_FAKE, matched: LOSS8_REAL, variant: 'SUFFIX_LOOKALIKE' });
    expect(calls.signTransaction).toBe(1);
  });

  test('onWarn false, a non-true value, or no onWarn declines without reaching the wallet', async () => {
    const xdr = build([pay(LOSS8_FAKE)]).toXDR();
    for (const onWarn of [async () => false, () => 'yes' as unknown as boolean, undefined]) {
      const err = await guarded({ history, onWarn }).signTransaction(xdr, opts).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(DoppelWarningDeclinedError);
      expect((err as DoppelWarningDeclinedError).code).toBe('DOPPEL_WARNING_DECLINED');
    }
    expect(calls.signTransaction).toBe(0);
  });

  test('BLOCK wins over WARN in the same transaction and onWarn is not asked', async () => {
    let asked = 0;
    const err = await blocked(
      guarded({ history, onWarn: () => ++asked > 0 }).signTransaction(build([pay(LOSS8_FAKE), pay(D3_FAKE)]).toXDR(), opts)
    );
    expect(err.recipient).toBe(D3_FAKE);
    expect(asked).toBe(0);
  });

  test('a failing history source fails closed, or passes with failOpen', async () => {
    const broken = () => {
      throw new Error('history down');
    };
    const xdr = build([pay(FRESH)]).toXDR();
    const err = await guarded({ history: broken }).signTransaction(xdr, opts).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DoppelCheckError);
    expect(((err as DoppelCheckError).cause as Error).message).toBe('history down');
    expect(calls.signTransaction).toBe(0);
    await guarded({ history: broken, failOpen: true }).signTransaction(xdr, opts);
    expect(calls.signTransaction).toBe(1);
  });

  test('undecodable XDR fails closed', async () => {
    const err = await guarded().signTransaction('not-xdr', opts).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DoppelCheckError);
    expect(calls.signTransaction).toBe(0);
  });

  test('a transaction with no value transfer is signed without a history lookup', async () => {
    let lookups = 0;
    const op = Operation.manageData({ name: 'k', value: 'v' });
    await guarded({ history: () => (lookups++, HISTORY) }).signTransaction(build([op]).toXDR(), opts);
    expect(lookups).toBe(0);
    expect(calls.signTransaction).toBe(1);
  });

  test('rejects history and api together', () => {
    expect(() => guarded({ history, api: 'http://localhost:1' })).toThrow(TypeError);
  });
});

describe('delegation', () => {
  test('signMessage, signAuthEntry and metadata are the inner module, untouched', async () => {
    const inner = new HanaModule();
    const g = withDoppel(inner, { history: () => [] });
    expect(g.productId).toBe('hana');
    expect(g.productName).toBe(inner.productName);
    expect(g.moduleType).toBe(inner.moduleType);
    expect(await g.isAvailable()).toBe(true);
    expect((await g.getAddress()).address).toBe(user.publicKey());
    await g.signMessage('hello', opts);
    expect(calls.signMessage).toBe(1);
    expect((await g.signAuthEntry('AAAA', opts)).signedAuthEntry).toBe('AAAA');
    expect(g.signMessage).toBe(g.signMessage);
  });

  test('optional members keep their presence so the kit probes them correctly', () => {
    const g: ModuleInterface = withDoppel(new HanaModule(), { history, registry: REG });
    expect(g.signAndSubmitTransaction).toBeUndefined();
    expect('signAndSubmitTransaction' in g).toBe(false);
    expect(g.disconnect).toBeUndefined();
    expect(g.isPlatformWrapper).toBeUndefined();
  });

  test('signAndSubmitTransaction is guarded when the inner module has it', async () => {
    let submitted = 0;
    class SubmittingHana extends HanaModule {
      async signAndSubmitTransaction(_xdr: string, _opts?: { networkPassphrase?: string }) {
        submitted++;
        return { status: 'success' as const };
      }
    }
    const g = withDoppel(new SubmittingHana(), { history, registry: REG });
    await blocked(g.signAndSubmitTransaction!(build([pay(D3_FAKE)]).toXDR(), opts));
    expect(submitted).toBe(0);
    expect(await g.signAndSubmitTransaction!(build([pay(D3_REAL)]).toXDR(), opts)).toEqual({ status: 'success' });
    expect(submitted).toBe(1);
  });

  test('defaultModules().map(m => withDoppel(m)) mirrors every module and guards sign-and-submit', async () => {
    const raw = defaultModules();
    const wrapped = defaultModules().map((m) => withDoppel(m, { history, registry: REG }));
    expect(wrapped.map((m) => m.productId)).toEqual(raw.map((m) => m.productId));
    const optional = ['signAndSubmitTransaction', 'isPlatformWrapper', 'onChange', 'disconnect'] as const;
    for (const [i, m] of wrapped.entries()) {
      for (const k of optional) expect(typeof m[k]).toBe(typeof raw[i]![k]);
    }
    const submitters = wrapped.filter((m) => m.signAndSubmitTransaction);
    expect(submitters.map((m) => m.productId).sort()).toEqual(['ghostsig', 'scopuly']);
    for (const m of submitters) await blocked(m.signAndSubmitTransaction!(build([pay(D3_FAKE)]).toXDR(), opts));
  });

  test('through StellarWalletsKit.signTransaction with the kit injecting the network', async () => {
    StellarWalletsKit.init({ modules: [withDoppel(new HanaModule(), { history, registry: REG })], selectedWalletId: 'hana', network: NETWORK as never });
    await blocked(StellarWalletsKit.signTransaction(build([pay(D3_FAKE)]).toXDR(), { address: user.publicKey() }));
    expect(calls.signTransaction).toBe(0);
    const res = await StellarWalletsKit.signTransaction(build([pay(D3_REAL)]).toXDR(), { address: user.publicKey() });
    expect(signed(res.signedTxXdr)).toBe(1);
  });
});

describe('decodeTransfers', () => {
  test('collects classic destinations with the memo, deduplicated', () => {
    const m = muxAddress(LOSS8_FAKE, 1n);
    const merge = Operation.accountMerge({ destination: FRESH, source: LOSS8_REAL });
    const tx = new TransactionBuilder(new Account(user.publicKey(), '1'), { fee: '100', networkPassphrase: NETWORK })
      .addOperation(pay(D3_REAL))
      .addOperation(pay(D3_REAL))
      .addOperation(pay(m))
      .addOperation(merge)
      .addMemo(Memo.text('586987697'))
      .setTimeout(300)
      .build();
    const d = decodeTransfers(tx.toXDR(), NETWORK);
    expect(d.transfers.map((t) => [t.kind, t.sender, t.destination, t.op])).toEqual([
      ['payment', user.publicKey(), D3_REAL, 0],
      ['payment', user.publicKey(), m, 2],
      ['accountMerge', LOSS8_REAL, FRESH, 3],
    ]);
    expect(d.memo).toEqual({ type: 'text', value: '586987697' });
  });

  test('reads both the host function and its auth tree', () => {
    const d = decodeTransfers(build([routerSwap(D3_FAKE)]).toXDR(), NETWORK);
    expect(d.transfers).toEqual([{ sender: user.publicKey(), destination: D3_FAKE, kind: 'transfer', op: 0 }]);
    expect(decodeTransfers(build([sacTransfer(LOSS8_REAL, FRESH)]).toXDR()).transfers[0]).toMatchObject({
      sender: LOSS8_REAL,
      destination: FRESH,
    });
  });
});

describe('api mode (POST /v1/check on a Doppel backend)', () => {
  // Same envelope as backend/src/routes/checkRoutes.ts; the verdict comes from the shared table.
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method !== 'POST' || url.pathname !== '/v1/check') return new Response('not found', { status: 404 });
      const body = (await req.json()) as { sender: string; destination: string };
      if (body.destination === FRESH) return new Response('{"success":false}', { status: 500 });
      const result = checkRecipient(body, { history: HISTORY, dustedSender: body.destination === LOSS8_FAKE });
      return Response.json({ success: true, error: null, data: result });
    },
  });
  afterAll(() => server.stop(true));
  const api = () => `http://localhost:${server.port}`;

  test('BLOCK from the API stops signing', async () => {
    const err = await blocked(guarded({ api: api() }).signTransaction(build([pay(D3_FAKE)]).toXDR(), opts));
    expect(err.matched).toBe(D3_REAL);
  });

  test('a backend signal (dusted sender) upgrades a suffix lookalike to BLOCK', async () => {
    const err = await blocked(guarded({ api: api() }).signTransaction(build([pay(LOSS8_FAKE)]).toXDR(), opts));
    expect(err.variant).toBe('SUFFIX_LOOKALIKE');
  });

  test('GO passes, an API error fails closed', async () => {
    await guarded({ api: { url: `${api()}/` } }).signTransaction(build([pay(D3_REAL)]).toXDR(), opts);
    expect(calls.signTransaction).toBe(1);
    const err = await guarded({ api: api() }).signTransaction(build([pay(FRESH)]).toXDR(), opts).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DoppelCheckError);
  });
});

describe('horizonHistory', () => {
  const sender = user.publicKey();
  const rec = (type: string, fields: Record<string, unknown>) => ({ type, transaction_successful: true, ...fields });
  // Horizon /accounts/{id}/payments record shapes, checked against horizon.stellar.org on 2026-12-23.
  const records = [
    rec('payment', { from: D3_FAKE, to: sender, amount: '0.0000001', asset_type: 'native' }),
    rec('payment', { from: sender, to: D3_REAL, amount: '250.0000000', asset_type: 'native' }),
    rec('create_account', { funder: LOSS8_REAL, account: sender, starting_balance: '5.0000000' }),
    rec('invoke_host_function', { asset_balance_changes: [{ type: 'transfer', from: sender, to: FRESH, amount: '3.0000000' }] }),
  ];
  let requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      requests.push(new URL(req.url).pathname + new URL(req.url).search);
      if (!req.url.includes(sender)) return new Response('{}', { status: 404 });
      return Response.json({ _links: { next: { href: `${req.url}&cursor=1` } }, _embedded: { records } });
    },
  });
  afterAll(() => server.stop(true));
  beforeEach(() => {
    requests = [];
  });

  test('outgoing and non-dust incoming count, dust from a poisoner does not', async () => {
    const h = [...(await horizonHistory({ url: `http://localhost:${server.port}` })(sender, {}))];
    expect(h.sort()).toEqual([D3_REAL, LOSS8_REAL, FRESH].sort());
    expect(h).not.toContain(D3_FAKE);
    expect(requests).toEqual([`/accounts/${sender}/payments?order=desc&limit=200`]);
  });

  test('a poisoner that dusted the user is still blocked with Horizon history', async () => {
    const g = guarded({ history: horizonHistory({ url: `http://localhost:${server.port}` }) });
    const err = await blocked(g.signTransaction(build([pay(D3_FAKE)]).toXDR(), opts));
    expect(err.matched).toBe(D3_REAL);
  });

  test('unknown account is empty history; unknown network without a URL fails closed', async () => {
    const other = Keypair.random().publicKey();
    expect([...(await horizonHistory({ url: `http://localhost:${server.port}` })(other, {}))]).toEqual([]);
    const err = await withDoppel(new HanaModule())
      .signTransaction(build([pay(FRESH)]).toXDR(), { networkPassphrase: 'Standalone Network ; February 2017' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DoppelCheckError);
  });
});

/** First poisoner the backend reports as listed on TESTNET_REGISTRY, from /v1/poisoners and its detail route. */
async function listedFromBackend(api: string): Promise<string> {
  const get = async <T>(path: string): Promise<T> => {
    // The local backend can take over 15 s per call while the indexer is busy.
    const res = await fetch(`${api}/v1${path}`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`backend ${path}: ${res.status}`);
    return ((await res.json()) as { data: T }).data;
  };
  let cursor: string | null = null;
  let seen = 0;
  // The attestor lists campaign lookalikes first, so check those before the rest of each page.
  for (let page = 0; page < 10 && seen < 250; page++) {
    const list: { items: { address: string; campaignId: string | null }[]; nextCursor: string | null } = await get(
      `/poisoners?limit=100${cursor ? `&cursor=${cursor}` : ''}`
    );
    const items = [...list.items].sort((x, y) => Number(!x.campaignId) - Number(!y.campaignId));
    for (const { address } of items) {
      if (++seen > 250) break;
      const d = await get<{ registry: { status: string; contract: string } }>(`/poisoners/${address}`);
      if (d.registry.status === 'listed' && d.registry.contract === TESTNET_REGISTRY) return address;
    }
    cursor = list.nextCursor;
    if (!cursor) break;
  }
  throw new Error(`backend has no listed poisoner on ${TESTNET_REGISTRY} yet (checked ${seen})`);
}

describe('threat registry (is_listed simulation)', () => {
  const pays = (to: string) => build([pay(to)]).toXDR();
  beforeEach(() => {
    rpcHits.length = 0;
    setRpcDown(false);
  });

  test('a listed address already in history is BLOCK, where history alone says GO', async () => {
    const withHistory = { history: () => [...HISTORY, LISTED] };
    await guarded({ ...withHistory, registry: false }).signTransaction(pays(LISTED), opts);
    expect(calls.signTransaction).toBe(1);
    const err = await blocked(guarded(withHistory).signTransaction(pays(LISTED), opts));
    expect(err.variant).toBe('KNOWN_POISONER');
    expect(err.finding.result.reasons.map((r) => r.code)).not.toContain('KNOWN_COUNTERPARTY');
    expect(calls.signTransaction).toBe(1);
  });

  test('a muxed address of a listed account is looked up by its base', async () => {
    const err = await blocked(guarded().signTransaction(pays(muxAddress(LISTED, 42n)), opts));
    expect(err.variant).toBe('KNOWN_POISONER');
    expect(rpcHits).toEqual([LISTED]);
  });

  test('api mode: a registry listing overrides a GO from the backend', async () => {
    const api = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { sender: string; destination: string };
        return Response.json({ success: true, error: null, data: checkRecipient(body, { history: [LISTED] }) });
      },
    });
    try {
      const err = await blocked(guarded({ api: `http://localhost:${api.port}` }).signTransaction(pays(LISTED), opts));
      expect(err.variant).toBe('KNOWN_POISONER');
      expect(err.finding.result.verdict).toBe('BLOCK');
    } finally {
      api.stop(true);
    }
  });

  test('answers are cached for the session, one simulation per address', async () => {
    const g = guarded();
    await g.signTransaction(pays(D3_REAL), opts);
    await g.signTransaction(build([pay(D3_REAL), pay(muxAddress(D3_REAL, 1n))]).toXDR(), opts);
    expect(rpcHits).toEqual([D3_REAL]);
    expect(calls.signTransaction).toBe(2);
  });

  test('RPC down fails closed, signs with failOpen, and the failure is not cached', async () => {
    const g = guarded();
    setRpcDown(true);
    const err = await g.signTransaction(pays(D3_REAL), opts).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DoppelCheckError);
    expect((err as Error).message).toContain('threat registry');
    expect(calls.signTransaction).toBe(0);
    await guarded({ history, failOpen: true }).signTransaction(pays(D3_REAL), opts);
    expect(calls.signTransaction).toBe(1);
    setRpcDown(false);
    await g.signTransaction(pays(D3_REAL), opts);
    expect(calls.signTransaction).toBe(2);
  });

  test('a network with no configured registry makes no RPC call', async () => {
    const g = withDoppel(new HanaModule(), { history, registry: {} });
    await g.signTransaction(pays(D3_REAL), { networkPassphrase: 'Public Global Stellar Network ; September 2015' });
    expect(rpcHits).toEqual([]);
    expect(calls.signTransaction).toBe(1);
  });

  // Uses an address the local backend's attestor reports as listed on the current registry (DOPPEL_API).
  test.skipIf(!process.env.DOPPEL_LIVE)(
    'live testnet registry blocks an address the backend listed (DOPPEL_LIVE=1)',
    async () => {
      const listed = await listedFromBackend(process.env.DOPPEL_API ?? 'http://127.0.0.1:3702');
      const g = withDoppel(new HanaModule(), { history: () => [listed] });
      const err = await blocked(g.signTransaction(pays(listed), opts));
      expect(err.variant).toBe('KNOWN_POISONER');
      await g.signTransaction(pays(D3_REAL), opts);
      expect(calls.signTransaction).toBe(1);
    },
    600_000
  );
});

describe('error path: Doppel contract codes from the wallet are named', () => {
  // Real FAILED tx from the testnet demo (packages/check/scripts/capture-errors.ts).
  const cap = JSON.parse(readFileSync(new URL('../../check/test/testnet-errors.json', import.meta.url), 'utf8')) as {
    policy: string;
    failed: { errorCode: number; resultXdr: string; diagnosticEventsXdr: string[] }[];
    simulations: { method: string; error: string | null }[];
  };
  const failing = (err: unknown) =>
    class extends HanaModule {
      async signAndSubmitTransaction(_xdr: string, _opts?: { networkPassphrase?: string }): Promise<{ status: 'success' }> {
        throw err;
      }
    };

  test('a submission failure carrying the #3907 diagnostics becomes DoppelContractError', async () => {
    const f = cap.failed.find((x) => x.errorCode === 3907)!;
    const raw = { status: 'FAILED', resultXdr: f.resultXdr, diagnosticEventsXdr: f.diagnosticEventsXdr };
    const Mod = failing({ code: -1, message: 'Transaction failed', ext: raw });
    const err = await withDoppel(new Mod(), { history, registry: REG })
      .signAndSubmitTransaction!(build([pay(D3_REAL)]).toXDR(), opts)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DoppelContractError);
    expect(err).toMatchObject({ code: 'DOPPEL_CONTRACT_ERROR', contractCode: 3907, contractErrorName: 'SuffixLookalike', contract: cap.policy });
    expect((err as Error).message).toContain('ends like one you paid before');
  });

  test('a simulation error string from the wallet is named too', async () => {
    const s = cap.simulations.find((x) => x.method === 'accept_admin')!.error!;
    const Mod = failing(new Error(s));
    const err = await withDoppel(new Mod(), { history, registry: REG })
      .signAndSubmitTransaction!(build([pay(D3_REAL)]).toXDR(), opts)
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ contractCode: 3909, contractErrorName: 'NoPendingAdmin' });
  });

  test('other wallet errors pass through unchanged', async () => {
    const original = { code: -4, message: 'User declined' };
    const Mod = failing(original);
    const err = await withDoppel(new Mod(), { history, registry: REG })
      .signAndSubmitTransaction!(build([pay(D3_REAL)]).toXDR(), opts)
      .catch((e: unknown) => e);
    expect(err).toBe(original);
  });
});
