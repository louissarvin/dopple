// Client only: import dynamically from event handlers, never at module scope of a route.
import {
  Networks,
  StellarWalletsKit,
  SwkAppDarkTheme,
} from '@creit.tech/stellar-wallets-kit'
import { defaultModules } from '@creit.tech/stellar-wallets-kit/modules/utils'
import {
  Asset,
  BASE_FEE,
  Horizon,
  Memo,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk'
import {
  DoppelBlockedError,
  DoppelCheckError,
  DoppelContractError,
  DoppelWarningDeclinedError,
  withDoppel,
} from '@doppel/swk'
import { z } from 'zod'
import { sendInputSchema } from './send'
import { deployments, txUrl } from './deployments'
import { messageOf } from './result'
import type { FindingInfo, SendInput, SendOutcome } from './send'
import type { DoppelFinding } from '@doppel/swk'

export const toInfo = (f: DoppelFinding): FindingInfo => ({
  recipient: f.recipient,
  matched: f.matched,
  variant: f.variant,
  reasons: f.result.reasons.map(({ code, severity, message }) => ({
    code,
    severity,
    message,
  })),
})

let warnHandler: (f: FindingInfo) => Promise<boolean> = () =>
  Promise.resolve(false)
export const setWarnHandler = (fn: typeof warnHandler): void => {
  warnHandler = fn
}

let ready = false
function init(): void {
  if (ready) return
  const modules = defaultModules().map((m) =>
    withDoppel(m, { onWarn: (f) => warnHandler(toInfo(f)) }),
  )
  StellarWalletsKit.init({
    modules,
    network: Networks.TESTNET,
    theme: SwkAppDarkTheme,
  })
  ready = true
}

const horizon = () => new Horizon.Server(deployments.horizonUrl)

export async function connect(): Promise<string> {
  init()
  const { address } = await StellarWalletsKit.authModal()
  return address
}

export async function disconnect(): Promise<void> {
  if (!ready) return
  await StellarWalletsKit.disconnect()
}

/** Testnet friendbot. Resolves true once the account is funded. */
export async function fundWithFriendbot(address: string): Promise<boolean> {
  const url = new URL('https://friendbot.stellar.org/')
  url.searchParams.set('addr', address)
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  return res.ok
}

const horizonErrorSchema = z.object({
  response: z.object({
    status: z.number().optional(),
    data: z
      .object({
        extras: z
          .object({
            result_codes: z
              .object({
                transaction: z.string().optional(),
                operations: z.array(z.string()).optional(),
              })
              .optional(),
          })
          .optional(),
      })
      .optional(),
  }),
})

function horizonMessage(err: unknown): string {
  const codes =
    horizonErrorSchema.safeParse(err).data?.response.data?.extras?.result_codes
  if (codes)
    return `Testnet rejected the payment (${[codes.transaction, ...(codes.operations ?? [])].filter(Boolean).join(', ')}).`
  return 'Could not reach Stellar testnet.'
}

const isNotFound = (err: unknown) =>
  horizonErrorSchema.safeParse(err).data?.response.status === 404

/** Builds a testnet XLM payment, runs it through the Doppel guarded wallet, submits when it was signed. */
export async function sendPayment(
  sender: string,
  input: SendInput,
): Promise<SendOutcome> {
  init()
  const parsed = sendInputSchema.safeParse(input)
  if (!parsed.success)
    return {
      status: 'error',
      message: parsed.error.issues[0]?.message ?? 'Invalid input',
    }
  const { recipient, amountXlm, memo } = parsed.data

  const seen = { warned: false }
  const prev = warnHandler
  setWarnHandler(async (f) => {
    seen.warned = true
    return prev(f)
  })

  try {
    const server = horizon()
    const account = await server.loadAccount(sender).catch((err: unknown) => {
      throw isNotFound(err)
        ? new Error(
            'This testnet account is not funded yet. Use the testnet faucet first.',
          )
        : err
    })
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: deployments.passphrase,
    })
      .addOperation(
        Operation.payment({
          destination: recipient,
          asset: Asset.native(),
          amount: amountXlm,
        }),
      )
      .setTimeout(180)
    if (memo) tx.addMemo(Memo.text(memo))
    const built = tx.build()

    const { signedTxXdr } = await StellarWalletsKit.signTransaction(
      built.toXDR(),
      {
        networkPassphrase: deployments.passphrase,
        address: sender,
      },
    )
    const signed = TransactionBuilder.fromXDR(
      signedTxXdr,
      deployments.passphrase,
    )
    const res = await server.submitTransaction(signed)
    return {
      status: 'submitted',
      hash: res.hash,
      verdict: seen.warned ? 'WARN' : 'GO',
      explorer: txUrl(res.hash),
    }
  } catch (err) {
    if (err instanceof DoppelBlockedError)
      return { status: 'blocked', finding: toInfo(err.finding) }
    if (err instanceof DoppelWarningDeclinedError)
      return { status: 'declined', finding: toInfo(err.finding) }
    if (err instanceof DoppelCheckError)
      return {
        status: 'error',
        message:
          'Doppel could not check this recipient, so nothing was signed.',
      }
    if (err instanceof DoppelContractError)
      return { status: 'error', message: err.message }
    if (err instanceof Error && err.message.startsWith('This testnet account'))
      return { status: 'error', message: err.message }
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      typeof err.code === 'number'
    )
      return {
        status: 'error',
        message: messageOf(err, 'The wallet refused the request.'),
      }
    return { status: 'error', message: horizonMessage(err) }
  } finally {
    setWarnHandler(prev)
  }
}

export type { FindingInfo, SendInput, SendOutcome } from './send'
