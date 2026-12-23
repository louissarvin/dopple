// Client only: import dynamically from event handlers. WebAuthn and IndexedDB do not exist on the server.
import { Asset, xdr } from '@stellar/stellar-sdk'
import { IndexedDBStorage, SmartAccountKit } from 'smart-account-kit'
import { decodeDoppelError } from '@doppel/check/errors'
import { deployments, txUrl } from './deployments'
import { sendInputSchema } from './send'
import type { SendInput } from './send'

/** An error whose message is safe to show. */
export class PasskeyError extends Error {
  override readonly name = 'PasskeyError'
}

const cancelled = (err: unknown) => err instanceof Error && err.name === 'NotAllowedError'

export type PasskeyOutcome =
  | { status: 'submitted'; hash: string; explorer: string }
  | { status: 'blocked'; code: number | null; name: string | null; reason: string }
  | { status: 'error'; message: string }

const RELAY_URL = import.meta.env.VITE_DOPPEL_RELAY_URL ?? 'http://127.0.0.1:3702/wallet/relay'
const sym = (s: string) => xdr.ScVal.scvSymbol(s)
const entry = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: sym(k), val: v })

/** DoppelParams map, keys in symbol order. Registry and suffix rules on, the same install the repo demo proves. */
export const doppelInstallParams = (): xdr.ScVal =>
  xdr.ScVal.scvMap([
    entry('known', xdr.ScVal.scvVoid()),
    entry('require_all_signers', xdr.ScVal.scvBool(false)),
    entry('strict', xdr.ScVal.scvBool(false)),
    entry('suffix_rule', xdr.ScVal.scvBool(true)),
    entry('use_registry', xdr.ScVal.scvBool(true)),
  ])

const XLM_SAC = Asset.native().contractId(deployments.passphrase)

let kit: SmartAccountKit | null = null
/** Newest simulation response the kit saw. Its diagnostic events name the contract error; the kit's own message drops them. */
let lastSimulation: unknown = null

/** Exported for the live e2e proof, which signs raw auth entries with the same kit and passkey. */
export function getKit(): SmartAccountKit {
  if (kit) return kit
  kit = new SmartAccountKit({
    rpcUrl: deployments.rpcUrl,
    networkPassphrase: deployments.passphrase,
    accountWasmHash: deployments.oz.accountWasmHash,
    webauthnVerifierAddress: deployments.oz.webauthnVerifier,
    relayerUrl: RELAY_URL,
    storage: new IndexedDBStorage(),
    rpName: 'Doppel',
    // No third-party discovery service: the wallet id comes from the stored session.
    indexerUrl: false,
  })
  const simulate = kit.rpc.simulateTransaction.bind(kit.rpc)
  kit.rpc.simulateTransaction = async (...args: Parameters<typeof simulate>) => {
    const res = await simulate(...args)
    lastSimulation = res
    return res
  }
  return kit
}

/** Reconnects a wallet from the stored session, without a prompt. Null when there is none. */
export async function restoreWallet(): Promise<string | null> {
  const r = await getKit().connectWallet()
  return r?.contractId ?? null
}

/** Creates a passkey, deploys the smart account through the relay with the threshold and Doppel policies, funds it from the faucet. */
export async function createWallet(): Promise<{ contractId: string; funded: boolean }> {
  const k = getKit()
  try {
    return await deploy(k)
  } catch (err) {
    if (cancelled(err)) throw new PasskeyError('The passkey prompt was cancelled.')
    if (err instanceof Error && /relay/i.test(err.message)) throw new PasskeyError(err.message)
    throw new PasskeyError('Could not create the wallet. Nothing was spent.')
  }
}

async function deploy(k: SmartAccountKit): Promise<{ contractId: string; funded: boolean }> {
  const name = `doppel-${crypto.randomUUID().slice(0, 8)}`
  const r = await k.createWallet('Doppel', name, {
    autoSubmit: true,
    autoFund: true,
    nativeTokenContract: XLM_SAC,
    policies: [
      { address: deployments.oz.threshold, type: 'threshold', installParams: { threshold: 1 } },
      { address: deployments.policy.id, type: 'custom', installParams: doppelInstallParams() },
    ],
  })
  if (r.submitResult && !r.submitResult.success) throw new Error(r.submitResult.error.message)
  return { contractId: r.contractId, funded: r.fundResult?.success === true }
}

export async function disconnectWallet(): Promise<void> {
  await getKit().disconnect()
}

const RELAY_BLOCK = /Blocked by Doppel:\s*([A-Za-z]+)/

/** Pays XLM from the passkey wallet. A policy rejection comes back as `blocked` with the contract's own error. */
export async function payFromWallet(input: SendInput): Promise<PasskeyOutcome> {
  const parsed = sendInputSchema.safeParse(input)
  if (!parsed.success) return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Invalid input' }
  let result
  lastSimulation = null
  try {
    result = await getKit().transfer(XLM_SAC, parsed.data.recipient, Number(parsed.data.amountXlm))
  } catch (err) {
    return { status: 'error', message: cancelled(err) ? 'The passkey prompt was cancelled.' : 'The payment could not be sent.' }
  }
  if (result.success) return { status: 'submitted', hash: result.hash, explorer: txUrl(result.hash) }

  const decoded = decodeDoppelError(lastSimulation, { registries: [deployments.registry.id] }) ?? decodeDoppelError(result.error, { registries: [deployments.registry.id] })
  if (decoded?.source === 'doppel') return { status: 'blocked', code: decoded.code, name: decoded.name, reason: decoded.message }
  const relay = RELAY_BLOCK.exec(result.error.message)
  if (relay) return { status: 'blocked', code: null, name: relay[1], reason: result.error.message }
  return { status: 'error', message: 'The payment failed. Nothing was sent.' }
}
