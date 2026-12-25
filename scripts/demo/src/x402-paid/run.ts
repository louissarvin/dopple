import { doppelX402, type X402Decision } from '@doppel/agent/x402';
import { Asset, Keypair, Networks } from '@stellar/stellar-sdk';
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from '@x402/core/http';
import { wrapFetchWithPayment, x402Client } from '@x402/fetch';
import { createEd25519Signer } from '@x402/stellar';
import { ExactStellarScheme } from '@x402/stellar/exact/client';
import { writeFileSync } from 'node:fs';
import { friendbot } from '../chain.ts';
import { X402_FACILITATOR, expertTx } from '../config.ts';
import { fail, log } from '../log.ts';
import { settledTransfer } from './horizon.ts';
import { X402_PAID_PROOFS_PATH, X402PaidFile, type X402PaidFileT } from './schema.ts';

/** A backend started with X402_PAY_TO set (see backend/.env.example); the default stack leaves it off. */
const BASE = process.env.DOPPEL_PAID_URL ?? 'http://127.0.0.1:3702';
const ENDPOINT = '/v1/paid/check';
/** AGENTS.md example pair: the destination is listed in the canonical registry, so the paid answer is BLOCK. */
const BODY = { sender: 'GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4', destination: 'GDEH7BILQDTZNMWPB6YYFZICYJMYK2RFADBZQU5F2TNTBUIKEUO7GKNI' };
const NATIVE_SAC = Asset.native().contractId(Networks.TESTNET);

/** Pays Doppel once over x402 on testnet for one check, then records the settlement in proofs/x402-paid-api.json. */
async function main(): Promise<void> {
  const url = `${BASE}${ENDPOINT}`;
  const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(BODY) };

  const probe = await fetch(url, init);
  const header = probe.headers.get('payment-required');
  if (probe.status !== 402 || !header) throw new Error(`${url} answered ${probe.status} without PAYMENT-REQUIRED; is X402_PAY_TO set on that backend?`);
  const required = decodePaymentRequiredHeader(header);
  const req = required.accepts[0];
  if (!req || req.scheme !== 'exact' || req.network !== 'stellar:testnet') throw new Error(`unexpected requirement ${JSON.stringify(req)}`);
  if (req.asset !== NATIVE_SAC) throw new Error(`this proof pays in native XLM (friendbot funds it); the backend asks for ${req.asset}`);
  log('x402Paid.required', { status: probe.status, payTo: req.payTo, asset: req.asset, amount: req.amount });

  const payer = Keypair.random();
  await friendbot(payer.publicKey());
  log('x402Paid.payer', { payer: payer.publicKey() });

  let decision: X402Decision | undefined;
  // x402 allows only default assets (USDC) unless told otherwise; this proof pays native XLM, capped at the asked price.
  const client = x402Client
    .fromConfig({
      schemes: [{ network: 'stellar:*', client: new ExactStellarScheme(createEd25519Signer(payer.secret(), 'stellar:testnet')) }],
      spendControls: { allowedAssets: [{ network: 'stellar:testnet', asset: NATIVE_SAC, maxAmountPerPayment: req.amount }] },
    })
    // The payer pins Doppel's address and price, and Doppel checks its own payTo before anything is signed.
    .onBeforePaymentCreation(
      doppelX402({ payer: payer.publicKey(), merchants: [req.payTo], cap: { asset: NATIVE_SAC, max: BigInt(req.amount) }, onDecision: (d) => (decision = d) }),
    );
  const paid = await wrapFetchWithPayment(fetch, client)(url, init);
  const res = decision?.assessment?.results[0]?.result;
  if (!decision || !res) throw new Error(`doppelX402 did not check payTo: ${decision?.error?.message ?? 'hook never ran'}`);
  log('x402Paid.hook', { payTo: decision.payTo, verdict: res.verdict });

  const body = (await paid.json()) as { success: boolean; data?: { verdict: 'GO' | 'WARN' | 'BLOCK'; reasons: { code: string }[] } };
  if (paid.status !== 200 || !body.success || !body.data) throw new Error(`paid request answered ${paid.status}: ${JSON.stringify(body).slice(0, 300)}`);
  const receiptHeader = paid.headers.get('payment-response');
  if (!receiptHeader) throw new Error('paid response has no PAYMENT-RESPONSE header');
  const receipt = decodePaymentResponseHeader(receiptHeader);
  if (!receipt.success || !receipt.transaction) throw new Error(`settlement failed: ${receipt.errorReason ?? 'no transaction'}`);
  log('x402Paid.settled', { hash: receipt.transaction, payer: receipt.payer, verdict: body.data.verdict, link: expertTx(receipt.transaction) });

  // Horizon may lag the facilitator by a ledger or two.
  let s: Awaited<ReturnType<typeof settledTransfer>> | undefined;
  for (let i = 0; i < 10 && !s; i++) {
    try {
      s = await settledTransfer(receipt.transaction);
    } catch (e) {
      if (i === 9) throw e;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  if (!s?.successful || s.from !== payer.publicKey() || s.to !== req.payTo || s.assetType !== 'native' || s.stroops !== req.amount) {
    throw new Error(`settlement does not match the requirement: ${JSON.stringify(s)}`);
  }

  const file: X402PaidFileT = X402PaidFile.parse({
    version: 1,
    network: 'stellar:testnet',
    createdAt: new Date().toISOString(),
    facilitator: X402_FACILITATOR,
    endpoint: ENDPOINT,
    requirement: { scheme: req.scheme, network: req.network, payTo: req.payTo, asset: req.asset, amount: req.amount, maxTimeoutSeconds: req.maxTimeoutSeconds },
    payer: payer.publicKey(),
    hook: { payTo: decision.payTo, verdict: res.verdict, reasons: res.reasons.map((r) => r.code) },
    check: { ...BODY, verdict: body.data.verdict, reasons: body.data.reasons.map((r) => r.code) },
    settlement: { hash: receipt.transaction, ledger: s.ledger, feeSource: s.feeSource, amount: s.stroops },
  });
  writeFileSync(X402_PAID_PROOFS_PATH, `${JSON.stringify(file, null, 2)}\n`);
  log('x402Paid.done', { path: X402_PAID_PROOFS_PATH, hash: file.settlement.hash, verdict: file.check.verdict });
}

main().catch((e) => fail('x402Paid.failed', e));
