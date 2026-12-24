import { parseAddress } from '@doppel/check';
import { DoppelCheckError, createRecipientGuard, simulateView, type DoppelOptions, type Transfer } from '@doppel/swk/core';
import { NETWORK_PASSPHRASE, SOROBAN_RPC_URLS, STELLAR_TESTNET, type NetworkId } from '@stellar/mpp';

/** The part of an mppx `Method.Client` the guard needs. */
interface CredentialClient {
  name: string;
  intent: string;
  createCredential: (parameters: never) => Promise<string>;
}

export interface DoppelMppOptions extends DoppelOptions {
  /** The paying account (G or C): its history is what a lookalike recipient imitates. */
  payer: string;
  /** Soroban RPC for reading a channel's recipient. Defaults to @stellar/mpp's per-network RPC. */
  rpcUrl?: string;
}

interface StellarRequest {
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
 * Throws DoppelBlockedError, DoppelWarningDeclinedError or DoppelCheckError; mppx then fails the fetch.
 */
export function doppelMpp<M extends CredentialClient>(method: M, opts: DoppelMppOptions): M {
  const check = mppRecipientCheck(opts);
  const channelTo = new Map<string, Promise<string>>();

  const recipientOf = async (intent: string, req: StellarRequest, network: NetworkId): Promise<string> => {
    if (intent === 'charge') {
      if (!req.recipient) throw new Error('charge challenge has no recipient');
      return req.recipient;
    }
    if (intent === 'channel') {
      const channel = req.channel;
      if (!channel || parseAddress(channel)?.kind !== 'C') throw new Error('channel challenge has no channel contract');
      let to = channelTo.get(channel);
      if (!to) {
        to = simulateView({
          rpcUrl: opts.rpcUrl ?? SOROBAN_RPC_URLS[network],
          contractId: channel,
          method: 'to',
          networkPassphrase: NETWORK_PASSPHRASE[network],
        }).then((v) => {
          if (typeof v !== 'string' || !parseAddress(v)) throw new Error(`channel ${channel} returned no recipient`);
          return v;
        });
        channelTo.set(channel, to);
        to.catch(() => channelTo.delete(channel));
      }
      return to;
    }
    throw new Error(`doppelMpp does not know the "${intent}" intent; refusing to sign`);
  };

  const createCredential = (async (params: Parameters<M['createCredential']>[0]) => {
    const { challenge } = params as { challenge: { intent: string; request: StellarRequest } };
    let network: NetworkId;
    let recipient: string;
    try {
      network = networkOf(challenge.request);
      recipient = await recipientOf(challenge.intent, challenge.request, network);
    } catch (err) {
      if (opts.failOpen) return method.createCredential(params as never);
      throw new DoppelCheckError('Doppel could not determine the payment recipient', { cause: err });
    }
    await check(recipient, network);
    return method.createCredential(params as never);
  }) as M['createCredential'];

  return { ...method, createCredential };
}
