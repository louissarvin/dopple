// The npm package, not the Node builtin: Vite externalizes `node:buffer` in the browser.
// eslint-disable-next-line node/prefer-node-protocol
import { Buffer } from 'buffer'
import {
  Account,
  Address,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  rpc,
  xdr,
} from '@stellar/stellar-sdk'
import { LIMITS } from './constants'
import { authPayload } from './encode'
import {
  contractErrors,
  returnValueFromMeta,
  statusFromResult,
} from './diagnostics'
import type { Keypair, Transaction } from '@stellar/stellar-sdk'
import type { ContractError, TxStatus } from './diagnostics'

export type ChainErrorCode =
  | 'FRIENDBOT_RATE_LIMITED'
  | 'FRIENDBOT_DOWN'
  | 'RPC_UNREACHABLE'
  | 'RPC_TIMEOUT'
  | 'WRONG_NETWORK'
  | 'SEND_REJECTED'
  | 'TX_FAILED'
  | 'FEE_TOO_HIGH'
  | 'ABORTED'

export class ChainError extends Error {
  readonly code: ChainErrorCode
  readonly hash?: string
  /** Fee charged, when the failed transaction reached the chain. */
  readonly feeCharged?: bigint
  constructor(
    code: ChainErrorCode,
    message: string,
    hash?: string,
    feeCharged?: bigint,
  ) {
    super(message)
    this.name = 'ChainError'
    this.code = code
    this.hash = hash
    this.feeCharged = feeCharged
  }
}

export interface Landed {
  hash: string
  status: TxStatus
  ledger: number
  feeCharged: bigint
  returnValue?: xdr.ScVal
}

export interface WalletSigner {
  wallet: string
  key: Keypair
  ruleId: number
}

export type SimOutcome =
  | { rejected: false }
  | { rejected: true; errors: Array<ContractError>; message: string }

type Build = (auth?: Array<xdr.SorobanAuthorizationEntry>) => xdr.Operation

export interface Chain {
  network: () => Promise<string>
  friendbot: (pub: string) => Promise<void>
  accountExists: (pub: string) => Promise<boolean>
  executableOf: (
    contract: string,
  ) => Promise<{ wasmHash: string; liveUntil: number; latest: number }>
  codeLive: (wasmHash: string) => Promise<boolean>
  readCall: (
    contract: string,
    fn: string,
    args: Array<xdr.ScVal>,
  ) => Promise<xdr.ScVal>
  invoke: (source: Keypair, op: xdr.Operation) => Promise<Landed>
  classic: (source: Keypair, ops: Array<xdr.Operation>) => Promise<Landed>
  walletInvoke: (
    payer: Keypair,
    w: WalletSigner,
    build: Build,
  ) => Promise<Landed>
  simulateWalletCall: (
    payer: Keypair,
    w: WalletSigner,
    build: Build,
  ) => Promise<SimOutcome>
}

export interface ChainConfig {
  rpcUrl: string
  friendbotUrl: string
  passphrase: string
  readSource: string
  signal: AbortSignal
  limits?: Partial<typeof LIMITS>
}

const TRANSIENT =
  /could not read the ledger state|captive core|ECONNRESET|ETIMEDOUT|socket hang up|status code 50[234]|network error|failed to fetch|load failed/i
const TIMEOUT = /timeout of \d+ms exceeded|timed out|ECONNABORTED/i

const first = (s: string) => s.split('\n')[0] ?? ''

export function createChain(cfg: ChainConfig): Chain {
  const lim = { ...LIMITS, ...cfg.limits }
  const { signal } = cfg
  const server = new rpc.Server(cfg.rpcUrl, { timeout: lim.rpcTimeoutMs })

  const live = () => {
    if (signal.aborted) throw new ChainError('ABORTED', 'The run was stopped.')
  }

  // `sent` calls ignore Cancel: once a transaction is submitted we keep watching it so its result is not lost.
  const sleep = (ms: number, sent = false) =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      const onAbort = () => {
        clearTimeout(t)
        reject(new ChainError('ABORTED', 'The run was stopped.'))
      }
      if (sent) return
      signal.addEventListener('abort', onAbort, { once: true })
    })

  // Retries transport failures only; a simulation result or a missing account is never retried here.
  async function rpcCall<T>(
    f: () => Promise<T>,
    retryable: (m: string) => boolean = (m) => TRANSIENT.test(m),
    sent = false,
  ): Promise<T> {
    for (let i = 0; ; i++) {
      if (!sent) live()
      try {
        return await f()
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e)
        if (e instanceof ChainError) throw e
        if (!retryable(m) && !TIMEOUT.test(m)) throw e
        if (i >= 3) {
          throw new ChainError(
            TIMEOUT.test(m) ? 'RPC_TIMEOUT' : 'RPC_UNREACHABLE',
            first(m),
          )
        }
        await sleep(1_500 * (i + 1), sent)
      }
    }
  }

  const txFor = (
    src: {
      accountId: () => string
      sequenceNumber: () => string
      incrementSequenceNumber: () => void
    },
    op: xdr.Operation,
  ) =>
    new TransactionBuilder(src, {
      fee: '100',
      networkPassphrase: cfg.passphrase,
    })
      .addOperation(op)
      .setTimeout(120)
      .build()

  const account = (pub: string) =>
    rpcCall(
      () => server.getAccount(pub),
      (m) => TRANSIENT.test(m) || /not found/i.test(m),
    )

  const capFee = (tx: Transaction) => {
    if (BigInt(tx.fee) > lim.maxFeePerTxStroops) {
      throw new ChainError(
        'FEE_TOO_HIGH',
        `fee ${tx.fee} stroops is above the cap of ${lim.maxFeePerTxStroops}`,
      )
    }
  }

  async function waitFor(hash: string): Promise<Landed> {
    for (let i = 0; i < lim.pollAttempts; i++) {
      const raw = await rpcCall(
        () => server._getTransaction(hash),
        undefined,
        true,
      )
      if (raw.status !== 'NOT_FOUND') {
        if (!raw.resultXdr || raw.ledger === undefined) {
          throw new ChainError(
            'TX_FAILED',
            `${raw.status} without a result`,
            hash,
          )
        }
        const { status, feeCharged } = statusFromResult(raw.resultXdr)
        return {
          hash,
          status,
          ledger: raw.ledger,
          feeCharged,
          returnValue: raw.resultMetaXdr
            ? returnValueFromMeta(raw.resultMetaXdr)
            : undefined,
        }
      }
      await sleep(lim.pollMs, true)
    }
    throw new ChainError(
      'RPC_TIMEOUT',
      'The transaction was not seen on chain in time.',
      hash,
    )
  }

  async function submit(
    tx: Transaction,
    signers: Array<Keypair>,
  ): Promise<Landed> {
    capFee(tx)
    for (const s of signers) tx.sign(s)
    live()
    let sent = await rpcCall(() => server.sendTransaction(tx))
    for (let i = 0; sent.status === 'TRY_AGAIN_LATER' && i < 5; i++) {
      await sleep(3_000)
      sent = await rpcCall(() => server.sendTransaction(tx))
    }
    if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
      const name = sent.errorResult?.result.type
      throw new ChainError(
        'SEND_REJECTED',
        `send ${sent.status}${name ? ` (${name})` : ''}`,
        sent.hash,
      )
    }
    const landed = await waitFor(sent.hash)
    if (landed.status !== 'SUCCESS')
      throw new ChainError(
        'TX_FAILED',
        'The transaction failed on chain.',
        landed.hash,
        landed.feeCharged,
      )
    return landed
  }

  async function recordAndSign(payer: Keypair, w: WalletSigner, build: Build) {
    const src = await account(payer.publicKey())
    const sim = await rpcCall(() =>
      server.simulateTransaction(txFor(src, build())),
    )
    if (rpc.Api.isSimulationError(sim))
      throw new ChainError(
        'TX_FAILED',
        `record simulation: ${first(sim.error)}`,
      )
    const { latestLedger } = await rpcCall(() => server.getHealth())
    const entries = sim.result?.auth ?? []
    const credOf = (c: xdr.SorobanCredentials) =>
      c.type === 'sorobanCredentialsAddress'
        ? c.address
        : c.type === 'sorobanCredentialsAddressV2'
          ? c.addressV2
          : undefined
    for (const e of entries) {
      const cred = credOf(e.credentials)
      if (cred && Address.fromScAddress(cred.address).toString() !== w.wallet) {
        throw new ChainError(
          'TX_FAILED',
          'The simulation asked for an authorization this run does not own.',
        )
      }
    }
    return Promise.all(
      entries.map((e) =>
        e.credentials.type === 'sorobanCredentialsSourceAccount'
          ? e
          : authorizeEntry(
              e,
              (_pre, payload) =>
                Promise.resolve({
                  signatureScVal: authPayload(
                    w.wallet,
                    w.key,
                    Buffer.from(payload),
                    [w.ruleId],
                  ),
                }),
              latestLedger + 100,
              cfg.passphrase,
            ),
      ),
    )
  }

  const enforceSim = async (
    payer: Keypair,
    build: Build,
    auth: Array<xdr.SorobanAuthorizationEntry>,
  ) => {
    const tx = txFor(await account(payer.publicKey()), build(auth))
    return { tx, sim: await rpcCall(() => server.simulateTransaction(tx)) }
  }

  return {
    async network() {
      return (await rpcCall(() => server.getNetwork())).passphrase
    },

    async friendbot(pub) {
      for (let i = 0; ; i++) {
        live()
        let res: Response
        try {
          res = await fetch(
            `${cfg.friendbotUrl}?addr=${encodeURIComponent(pub)}`,
            { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) },
          )
        } catch {
          if (signal.aborted) {
            throw new ChainError('ABORTED', 'The run was stopped.')
          }
          // A 429 carries no CORS headers, so the browser reports it as a failed fetch too.
          if (i >= 2) {
            throw new ChainError(
              'FRIENDBOT_DOWN',
              'Friendbot could not be reached. It may be rate limiting this address.',
            )
          }
          await sleep(3_000 * (i + 1))
          continue
        }
        if (res.ok) return
        if (res.status === 429) {
          throw new ChainError(
            'FRIENDBOT_RATE_LIMITED',
            'friendbot answered 429',
          )
        }
        if (res.status < 500 || i >= 3) {
          throw new ChainError(
            'FRIENDBOT_DOWN',
            `friendbot answered ${res.status}`,
          )
        }
        await sleep(3_000 * (i + 1))
      }
    },

    async accountExists(pub) {
      try {
        await rpcCall(() => server.getAccount(pub))
        return true
      } catch (e) {
        if (e instanceof Error && /not found/i.test(e.message)) return false
        throw e
      }
    },

    async executableOf(contract) {
      const key = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: new Address(contract).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        }),
      )
      const res = await rpcCall(() => server.getLedgerEntries(key))
      const e = res.entries.at(0)
      if (!e || e.val.type !== 'contractData')
        throw new ChainError('TX_FAILED', `no instance for ${contract}`)
      const v = e.val.contractData.val
      if (v.type !== 'scvContractInstance')
        throw new ChainError('TX_FAILED', `${contract} is not an instance`)
      const ex = v.instance.executable
      if (ex.type !== 'contractExecutableWasm')
        throw new ChainError('TX_FAILED', `${contract} is not a wasm contract`)
      return {
        wasmHash: Buffer.from(ex.wasmHash.value).toString('hex'),
        liveUntil: e.liveUntilLedgerSeq ?? 0,
        latest: res.latestLedger,
      }
    },

    async codeLive(wasmHash) {
      const key = xdr.LedgerKey.contractCode(
        new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHash, 'hex') }),
      )
      const res = await rpcCall(() => server.getLedgerEntries(key))
      const e = res.entries.at(0)
      return !!e && (e.liveUntilLedgerSeq ?? 0) >= res.latestLedger
    },

    async readCall(contract, fn, args) {
      const tx = txFor(
        new Account(cfg.readSource, '0'),
        Operation.invokeContractFunction({ contract, function: fn, args }),
      )
      const sim = await rpcCall(() => server.simulateTransaction(tx))
      if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
        throw new ChainError(
          'TX_FAILED',
          `read ${fn}: ${rpc.Api.isSimulationError(sim) ? first(sim.error) : 'no result'}`,
        )
      }
      return sim.result.retval
    },

    async invoke(source, op) {
      const src = await account(source.publicKey())
      const built = txFor(src, op)
      const prepared = await rpcCall(() =>
        server.prepareTransaction(built),
      ).catch((e: unknown) => {
        if (e instanceof ChainError) throw e
        throw new ChainError(
          'TX_FAILED',
          `simulation rejected: ${first(e instanceof Error ? e.message : String(e))}`,
        )
      })
      return submit(prepared, [source])
    },

    async classic(source, ops) {
      const acct = await account(source.publicKey())
      const b = new TransactionBuilder(acct, {
        fee: '1000',
        networkPassphrase: cfg.passphrase,
      }).setTimeout(120)
      for (const op of ops) b.addOperation(op)
      return submit(b.build(), [source])
    },

    async walletInvoke(payer, w, build) {
      const auth = await recordAndSign(payer, w, build)
      const { tx, sim } = await enforceSim(payer, build, auth)
      if (rpc.Api.isSimulationError(sim)) {
        const errs = contractErrors(sim.events)
          .map((e) => `#${e.code} from ${e.contract}`)
          .join(', ')
        throw new ChainError(
          'TX_FAILED',
          `enforce simulation rejected: ${errs || first(sim.error)}`,
        )
      }
      return submit(rpc.assembleTransaction(tx, sim).build(), [payer])
    },

    async simulateWalletCall(payer, w, build) {
      const auth = await recordAndSign(payer, w, build)
      const { sim } = await enforceSim(payer, build, auth)
      if (!rpc.Api.isSimulationError(sim)) return { rejected: false }
      return {
        rejected: true,
        errors: contractErrors(sim.events),
        message: first(sim.error),
      }
    },
  }
}
