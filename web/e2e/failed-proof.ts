/// <reference types="node" />
// Lands a policy refusal as a FAILED testnet transaction (research 05 section 3.2): our own funded fee payer, no
// simulation of the final tx, and a footprint hand-built from a record sim of the failing call plus an enforce sim
// of a payment the wallet may make. The user-facing page never does this; it refuses before submitting.
import {
  Account,
  Address,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk'
import { contractErrors, footprintMisses } from '../../scripts/demo/src/diagnostics.ts'
import { planFootprint, sorobanData } from '../../scripts/demo/src/footprint.ts'
import { POLICY, REGISTRY, RPC_URL } from './real'

const server = new rpc.Server(RPC_URL)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const sym = (s: string) => xdr.ScVal.scvSymbol(s)
const addr = (a: string) => new Address(a).toScVal()
const XLM_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'

const transferOp = (wallet: string, dest: string, stroops: bigint, auth?: Array<xdr.SorobanAuthorizationEntry>) =>
  Operation.invokeContractFunction({
    contract: XLM_SAC,
    function: 'transfer',
    args: [addr(wallet), addr(dest), nativeToScVal(stroops, { type: 'i128' })],
    ...(auth ? { auth } : {}),
  })

const dataKey = (contract: string, key: xdr.ScVal, durability: xdr.ContractDataDurability) =>
  xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(contract).toScAddress(), key, durability }))
const PERSISTENT = xdr.ContractDataDurability.persistent

/** Keys the policy reads for `dest` before it rejects (doppel-policy check_destination). */
function destKeys(wallet: string, dest: string): Array<xdr.LedgerKey> {
  const fp = Buffer.from(dest.slice(0, 4) + dest.slice(-4), 'ascii')
  const suf = Buffer.from(dest.slice(-4), 'ascii')
  return [
    dataKey(POLICY, xdr.ScVal.scvVec([sym('Allow'), addr(wallet), addr(dest)]), PERSISTENT),
    dataKey(POLICY, xdr.ScVal.scvVec([sym('Fp'), addr(wallet), xdr.ScVal.scvBytes(fp)]), PERSISTENT),
    dataKey(POLICY, xdr.ScVal.scvVec([sym('Suf'), addr(wallet), xdr.ScVal.scvU32(dest.charCodeAt(0)), xdr.ScVal.scvBytes(suf)]), PERSISTENT),
    dataKey(REGISTRY, xdr.ScVal.scvVec([sym('Threat'), addr(dest)]), xdr.ContractDataDurability.temporary),
  ]
}

/** Signs one recorded auth entry with the passkey, in the page. */
export type EntrySigner = (entryBase64: string, expirationLedger: number) => Promise<string>

async function recordAndSign(payer: string, wallet: string, dest: string, sign: EntrySigner) {
  const src = await server.getAccount(payer)
  const op = transferOp(wallet, dest, 10_000_000n)
  const sim = await server.simulateTransaction(new TransactionBuilder(src, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET }).addOperation(op).setTimeout(120).build())
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error(`record sim failed for ${dest}`)
  const { sequence } = await server.getLatestLedger()
  const auth: Array<xdr.SorobanAuthorizationEntry> = []
  for (const e of sim.result?.auth ?? []) {
    auth.push(xdr.SorobanAuthorizationEntry.fromXDR(await sign(e.toXDR('base64'), sequence + 300), 'base64'))
  }
  return { sim, auth }
}

export interface Proof {
  hash: string
  status: string
  ledger: number
  contractCodes: Array<number>
}

export async function landPolicyRefusal(o: { wallet: string; poisoner: string; sibling: string; sign: EntrySigner; submit: boolean }): Promise<Proof | { dryRun: true; wouldFail: boolean }> {
  const payer = Keypair.random()
  const fb = await fetch(`https://friendbot.stellar.org/?addr=${payer.publicKey()}`)
  if (!fb.ok) throw new Error(`friendbot ${fb.status}`)

  const failing = await recordAndSign(payer.publicKey(), o.wallet, o.poisoner, o.sign)
  const sibling = await recordAndSign(payer.publicKey(), o.wallet, o.sibling, o.sign)

  // Enforce sim of the sibling supplies the __check_auth footprint (wallet, verifier, policy, registry).
  const src = await server.getAccount(payer.publicKey())
  const sibSim = await server.simulateTransaction(
    new TransactionBuilder(src, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET }).addOperation(transferOp(o.wallet, o.sibling, 10_000_000n, sibling.auth)).setTimeout(120).build(),
  )
  if (!rpc.Api.isSimulationSuccess(sibSim)) throw new Error('sibling enforce sim failed')
  if (!rpc.Api.isSimulationSuccess(failing.sim)) throw new Error('failing record sim has no result')

  const nonceOf = (e: xdr.SorobanAuthorizationEntry) => (e.credentials.type === 'sorobanCredentialsAddress' ? e.credentials.address.nonce : undefined)
  const plan = planFootprint({
    failing: failing.sim.transactionData.build(),
    failingMinFee: BigInt(failing.sim.minResourceFee),
    sibling: sibSim.transactionData.build(),
    siblingMinFee: BigInt(sibSim.minResourceFee),
    extraReadOnly: destKeys(o.wallet, o.poisoner),
    siblingNonce: sibling.auth.map(nonceOf).find((n) => n !== undefined),
  })

  // The final tx is never simulated. Check the refusal with enforce mode first, for the report.
  const acct = await server.getAccount(payer.publicKey())
  const enforce = await server.simulateTransaction(
    new TransactionBuilder(new Account(payer.publicKey(), acct.sequenceNumber()), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
      .addOperation(transferOp(o.wallet, o.poisoner, 10_000_000n, failing.auth))
      .setTimeout(120)
      .build(),
  )
  if (!o.submit) return { dryRun: true, wouldFail: rpc.Api.isSimulationError(enforce) }

  const tx = new TransactionBuilder(acct, { fee: (100n + plan.resourceFee).toString(), networkPassphrase: Networks.TESTNET })
    .setSorobanData(sorobanData(plan))
    .addOperation(transferOp(o.wallet, o.poisoner, 10_000_000n, failing.auth))
    .setTimeout(120)
    .build()
  tx.sign(payer)
  const sent = await server.sendTransaction(tx)
  if (sent.status === 'ERROR') throw new Error(`send rejected: ${sent.errorResult?.toXDR('base64')}`)
  let got = await server.getTransaction(sent.hash)
  for (let i = 0; i < 40 && got.status === rpc.Api.GetTransactionStatus.NOT_FOUND; i++) {
    await sleep(1500)
    got = await server.getTransaction(sent.hash)
  }
  const events = (got as { diagnosticEventsXdr?: Array<xdr.DiagnosticEvent> }).diagnosticEventsXdr
  const misses = footprintMisses(events)
  if (misses.length) throw new Error(`footprint miss ${sent.hash}: ${misses[0]}`)
  const codes = contractErrors(events).map((e) => e.code)
  return { hash: sent.hash, status: got.status, ledger: 'ledger' in got ? got.ledger : 0, contractCodes: [...new Set(codes)] }
}
