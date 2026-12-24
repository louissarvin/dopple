import type { CheckResult } from '@doppel/check';
import { doppelX402, type X402Decision } from '@doppel/agent/x402';
import { Keypair, authorizeEntry } from '@stellar/stellar-sdk';
import { HTTPFacilitatorClient } from '@x402/core/server';
import { decodePaymentRequiredHeader } from '@x402/core/http';
import { paymentMiddleware, x402ResourceServer } from '@x402/fastify';
import { wrapFetchWithPayment, x402Client } from '@x402/fetch';
import type { ClientStellarSigner } from '@x402/stellar';
import { ExactStellarScheme } from '@x402/stellar/exact/client';
import { ExactStellarScheme as ServerScheme } from '@x402/stellar/exact/server';
import Fastify from 'fastify';
import { X402_FACILITATOR } from './config.ts';
import { log } from './log.ts';
import { authPayload } from './wallet.ts';

export interface X402AbortLog {
  url: string;
  facilitator: string;
  status402: number;
  accepted: { scheme: string; network: string; asset: string; amount: string; payTo: string };
  hook: { payTo: string; verdict: CheckResult['verdict']; reasons: string[]; imitates: string | null };
  error: string;
  signCalls: number;
  txSubmitted: false;
}

/**
 * A real x402 paywall (Fastify + x402.org facilitator) whose payTo was swapped to `payTo`.
 * The agent's client pays from `wallet` (a C account, signed by the agent key on `ruleId`) and
 * runs the shipped doppelX402 hook (@doppel/agent), which must abort before anything is signed.
 */
export async function x402Abort(o: { payTo: string; wallet: string; agent: Keypair; ruleId: number; history: string[] }): Promise<X402AbortLog> {
  const app = Fastify({ logger: false });
  const resource = new x402ResourceServer(new HTTPFacilitatorClient({ url: X402_FACILITATOR })).register('stellar:testnet', new ServerScheme());
  paymentMiddleware(
    app,
    {
      'POST /v1/premium': {
        accepts: [{ scheme: 'exact', price: '$0.01', network: 'stellar:testnet', payTo: o.payTo, maxTimeoutSeconds: 60 }],
        description: 'Demo paid API whose payTo was swapped to a lookalike',
      },
    },
    resource,
  );
  app.post('/v1/premium', async () => ({ ok: true }));
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const url = `${base}/v1/premium`;
  try {
    const probe = await fetch(url, { method: 'POST' });
    const header = probe.headers.get('payment-required');
    if (probe.status !== 402 || !header) throw new Error(`paywall answered ${probe.status} without PAYMENT-REQUIRED`);
    const req = decodePaymentRequiredHeader(header).accepts[0];
    if (!req) throw new Error('PAYMENT-REQUIRED has no accepts');

    let signCalls = 0;
    const signer: ClientStellarSigner = {
      address: o.wallet,
      signAuthEntry: async () => {
        signCalls++;
        throw new Error('a C account signs through authorizeEntry');
      },
      authorizeEntry: (entry, _signer, validUntil, passphrase) => {
        signCalls++;
        return authorizeEntry(entry, async (_pre, payload) => ({ signatureScVal: authPayload(o.wallet, o.agent, Buffer.from(payload), [o.ruleId]) }), validUntil, passphrase);
      },
    };

    let decision: X402Decision | undefined;
    const client = new x402Client()
      .register('stellar:*', new ExactStellarScheme(signer))
      .onBeforePaymentCreation(doppelX402({ payer: o.wallet, history: () => o.history, onDecision: (d) => (decision = d) }));

    let error: string | undefined;
    try {
      const paid = await wrapFetchWithPayment(fetch, client)(url, { method: 'POST' });
      throw new Error(`payment was not aborted (HTTP ${paid.status})`);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      if (!/aborted/i.test(error)) throw e;
    }
    if (!decision) throw new Error('hook never ran');
    const res = decision.assessment?.results[0]?.result;
    if (!res) throw new Error(`doppelX402 could not check payTo: ${decision.error?.message ?? 'no result'}`);
    const hook: X402AbortLog['hook'] = {
      payTo: decision.payTo,
      verdict: res.verdict,
      reasons: res.reasons.map((x) => `${x.code}: ${x.message}`),
      imitates: res.match?.address ?? null,
    };
    log('x402.hook', hook);
    if (signCalls !== 0) throw new Error(`signer called ${signCalls} times before abort`);
    return {
      url,
      facilitator: X402_FACILITATOR,
      status402: probe.status,
      accepted: { scheme: req.scheme, network: req.network, asset: req.asset, amount: req.amount, payTo: req.payTo },
      hook,
      error,
      signCalls,
      txSubmitted: false,
    };
  } finally {
    await app.close();
  }
}
