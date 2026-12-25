import { parseAddress } from '@doppel/check';
import { DoppelCheckError, createRecipientGuard, simulateView, type DoppelOptions, type Transfer } from '@doppel/swk/core';
import { NETWORK_PASSPHRASE, SOROBAN_RPC_URLS, STELLAR_TESTNET, type NetworkId } from '@stellar/mpp';
import { limitChecker, type PaymentLimits } from './limits.ts';

export { DoppelLimitError, type PaymentLimits } from './limits.ts';

/** The part of an mppx `Method.Client` the guard needs. */
interface CredentialClient {
  name: string;
  intent: string;
  createCredential: (parameters: never) => Promise<string>;
}

export interface DoppelMppOptions extends DoppelOptions, PaymentLimits {
  /** The paying account (G or C): its history is what a lookalike recipient imitates. */
  payer: string;
  /** Soroban RPC for reading a channel's recipient. Defaults to @stellar/mpp's per-network RPC. */
  rpcUrl?: string;
}

interface StellarRequest {
  amount?: string;
  currency?: string;
  recipient?: string;
  channel?: string;
  methodDetails?: { network?: string };
}

/** Mirrors @stellar/mpp's resolveNetworkId: a missing network means testnet. */
function networkOf(req: StellarRequest): NetworkId {
  const n = req.methodDetails?.network ?? STELLAR_TESTNET;
  if (!(n in NETWORK_PASSPHRASE)) throw new Error(`Unsupported Stellar network identifier: "${n}"`);
  return n as NetworkId;
}

/**
 * Checks a payment recipient with the same history and registry logic as withDoppel.
 * Use it before deploying a one-way channel, whose recipient is fixed at open.
 */
export function mppRecipientCheck(opts: DoppelMppOptions): (recipient: string, network?: NetworkId) => Promise<void> {
  if (!parseAddress(opts.payer)) throw new TypeError('doppelMpp: payer must be a G, M or C address');
  const guard = createRecipientGuard(opts);
  return async (recipient, network = STELLAR_TESTNET) => {
    const t: Transfer = { sender: opts.payer, destination: recipient, kind: 'transfer', op: 0 };
    await guard([t], { networkPassphrase: NETWORK_PASSPHRASE[network] });
  };
}

/**
 * Wraps a @stellar/mpp client method so its credential is only created for a safe recipient.
 * Charge: checks the server-chosen `recipient` before the SAC transfer auth is built or signed.
 * Channel: reads the channel contract's `to()` once and checks it before any commitment is signed.
 * With `merchants` or `cap`, a recipient off the list or an amount over the cap is refused first
 * (DoppelLimitError); limits always fail closed, even with `failOpen`.
 * Throws DoppelBlockedError, DoppelWarningDeclinedError or DoppelCheckError; mppx then fails the fetch.
 */
export function doppelMpp<M extends CredentialClient>(method: M, opts: DoppelMppOptions): M {
  const check = mppRecipientCheck(opts);
  const limit = limitChecker(opts, 'doppelMpp');
  const limited = opts.merchants !== undefined || opts.cap !== undefined;
  const views = new Map<string, Promise<string>>();

  // A channel's `to()` and `token()` are fixed at deploy, so each is read once per channel.
  const channelView = (channel: string, fn: 'to' | 'token', network: NetworkId): Promise<string> => {
    const key = `${network}:${channel}:${fn}`;
    let v = views.get(key);
    if (!v) {
      v = simulateView({
        rpcUrl: opts.rpcUrl ?? SOROBAN_RPC_URLS[network],
        contractId: channel,
        method: fn,
        networkPassphrase: NETWORK_PASSPHRASE[network],
      }).then((x) => {
        if (typeof x !== 'string' || !parseAddress(x)) throw new Error(`channel ${channel} returned no ${fn}`);
        return x;
      });
      views.set(key, v);
      v.catch(() => views.delete(key));
    }
    return v;
  };

  const paymentOf = async (intent: string, req: StellarRequest, network: NetworkId) => {
    const amount = req.amount ?? '';
    if (intent === 'charge') {
      if (!req.recipient) throw new Error('charge challenge has no recipient');
      return { recipient: req.recipient, amount, asset: req.currency };
    }
    if (intent === 'channel') {
      const channel = req.channel;
      if (!channel || parseAddress(channel)?.kind !== 'C') throw new Error('channel challenge has no channel contract');
      const [recipient, asset] = await Promise.all([
        channelView(channel, 'to', network),
        opts.cap ? channelView(channel, 'token', network) : undefined,
      ]);
      return { recipient, amount, asset };
    }
    throw new Error(`doppelMpp does not know the "${intent}" intent; refusing to sign`);
  };

  const createCredential = (async (params: Parameters<M['createCredential']>[0]) => {
    const { challenge } = params as { challenge: { intent: string; request: StellarRequest } };
    let network: NetworkId;
    let payment: Awaited<ReturnType<typeof paymentOf>>;
    try {
      network = networkOf(challenge.request);
      payment = await paymentOf(challenge.intent, challenge.request, network);
    } catch (err) {
      if (opts.failOpen && !limited) return method.createCredential(params as never);
      throw new DoppelCheckError('Doppel could not determine the payment recipient', { cause: err });
    }
    limit(payment);
    await check(payment.recipient, network);
    return method.createCredential(params as never);
  }) as M['createCredential'];

  return { ...method, createCredential };
}
