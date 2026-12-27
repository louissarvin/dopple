import { Keypair, Operation, scValToNative, xdr } from '@stellar/stellar-sdk'
import { accountUrl, contractUrl, txUrl } from '../deployments'
import { ChainError, createChain } from './chain.client'
import {
  AGENT_NET,
  CONTRACTS,
  LISTED_POISONER,
  READ_SOURCE,
  RECORDED_REFUSALS,
} from './constants'
import {
  addRecipientOp,
  addr,
  agentRuleArgs,
  deployWalletOp,
  enforcementOrder,
  transferOp,
  walletCallOp,
} from './encode'
import { PLAN, STEPS } from './steps'
import type {
  Chain,
  ChainErrorCode,
  Landed,
  WalletSigner,
} from './chain.client'
import type { StepId } from './steps'

export interface StepUpdate {
  id: StepId
  status: 'running' | 'done' | 'refused' | 'failed'
  detail?: string
  tx?: { hash: string; url: string; feeCharged: string }
  refusal?: {
    contract: string
    code: number
    name: string
    simulated: true
    recordedTx: string
  }
  observed?: { contract: string; code: number } | null
  links?: Array<{ label: string; url: string }>
}

export interface Roles {
  payer: string
  owner: string
  agent: string
  merchant: string
  stranger: string
  newcomer: string
  poisoner: string
}

export type RunEvent =
  | { type: 'roles'; roles: Roles }
  | { type: 'wallet'; wallet: string; ruleId: number; policies: Array<string> }
  | { type: 'step'; step: StepUpdate }
  | {
      type: 'done'
      summary: {
        feesStroops: string
        txs: number
        seconds: number
        wallet: string
      }
    }
  | {
      type: 'error'
      stepId: StepId
      code: ChainErrorCode | 'UNEXPECTED_OUTCOME'
      message: string
      /** Hash of the transaction that failed, when it reached the chain. */
      hash?: string
      /** What the run had spent when it stopped. */
      spent?: { feesStroops: string; txs: number }
    }

class Unexpected extends Error {}

let inFlight = false

const AGENT_POLICY_ORDER = [
  CONTRACTS.allowlist.id,
  CONTRACTS.threshold.id,
  CONTRACTS.policy.id,
  CONTRACTS.spendingLimit.id,
]

/** Runs the agent wallet demo on testnet. Keys are local to this call and never leave it. */
export async function runAgentDemo(opts: {
  onEvent: (e: RunEvent) => void
  signal: AbortSignal
  chain?: Chain
}): Promise<void> {
  if (inFlight) throw new Error('A run is already in progress.')
  inFlight = true
  const started = Date.now()
  let current: StepId = 'preflight'
  let fees = 0n
  let txs = 0
  const emit = opts.onEvent
  const step = (u: StepUpdate) => emit({ type: 'step', step: u })

  try {
    const chain =
      opts.chain ??
      createChain({
        rpcUrl: AGENT_NET.rpcUrl,
        friendbotUrl: AGENT_NET.friendbotUrl,
        passphrase: AGENT_NET.passphrase,
        readSource: READ_SOURCE,
        signal: opts.signal,
      })

    const payer = Keypair.random()
    const owner = Keypair.random()
    const agent = Keypair.random()
    const merchant = Keypair.random().publicKey()
    const stranger = Keypair.random().publicKey()
    const newcomer = Keypair.random().publicKey()
    emit({
      type: 'roles',
      roles: {
        payer: payer.publicKey(),
        owner: owner.publicKey(),
        agent: agent.publicKey(),
        merchant,
        stranger,
        newcomer,
        poisoner: LISTED_POISONER,
      },
    })

    const begin = (id: StepId, detail?: string) => {
      current = id
      step({ id, status: 'running', ...(detail ? { detail } : {}) })
    }
    const landed = (id: StepId, l: Landed, extra: Partial<StepUpdate> = {}) => {
      fees += l.feeCharged
      txs++
      step({
        id,
        status: 'done',
        tx: {
          hash: l.hash,
          url: txUrl(l.hash),
          feeCharged: l.feeCharged.toString(),
        },
        ...extra,
      })
    }

    // 1. preflight
    begin(
      'preflight',
      'Reading the network, the contract hashes and the registry.',
    )
    if ((await chain.network()) !== AGENT_NET.passphrase) {
      throw new ChainError('WRONG_NETWORK', 'The RPC is not on testnet.')
    }
    for (const c of [
      CONTRACTS.policy,
      CONTRACTS.registry,
      CONTRACTS.allowlist,
      CONTRACTS.spendingLimit,
      CONTRACTS.threshold,
      CONTRACTS.ed25519Verifier,
    ]) {
      const x = await chain.executableOf(c.id)
      if (x.wasmHash !== c.wasm)
        throw new Unexpected(`${c.id} runs ${x.wasmHash}, expected ${c.wasm}`)
      if (x.liveUntil < x.latest) throw new Unexpected(`${c.id} is archived`)
    }
    if (!(await chain.codeLive(CONTRACTS.ozAccountWasm)))
      throw new Unexpected('The OZ account wasm is not live on testnet.')
    const listed = scValToNative(
      await chain.readCall(CONTRACTS.registry.id, 'is_listed', [
        addr(LISTED_POISONER),
      ]),
    )
    if (listed !== true) {
      throw new Unexpected(
        "The example poisoner's registry listing has expired. The recorded proofs below still hold.",
      )
    }
    step({
      id: 'preflight',
      status: 'done',
      detail:
        'Testnet, six contract hashes and the poisoner listing all check out.',
    })

    // 2. fund
    begin('fund', 'Asking friendbot for 10,000 test XLM.')
    await chain.friendbot(payer.publicKey())
    step({
      id: 'fund',
      status: 'done',
      links: [{ label: 'Fee payer', url: accountUrl(payer.publicKey()) }],
    })

    // 3. accounts
    begin('accounts')
    const create = [merchant, stranger, newcomer]
    if (!(await chain.accountExists(LISTED_POISONER)))
      create.push(LISTED_POISONER)
    const made = await chain.classic(
      payer,
      create.map((destination) =>
        Operation.createAccount({ destination, startingBalance: '1' }),
      ),
    )
    landed('accounts', made)

    // 4. deploy
    begin(
      'deploy',
      'Deploying the account with [threshold(1), Doppel] on its owner rule.',
    )
    const deployed = await chain.invoke(
      payer,
      deployWalletOp(
        payer.publicKey(),
        owner,
        crypto.getRandomValues(new Uint8Array(32)),
      ),
    )
    if (!deployed.returnValue)
      throw new Unexpected('The deploy returned no contract address.')
    const wallet = String(scValToNative(deployed.returnValue))
    landed('deploy', deployed, {
      links: [{ label: 'Wallet contract', url: contractUrl(wallet) }],
    })

    // 5. fundWallet
    begin('fundWallet')
    const funded = await chain.invoke(
      payer,
      transferOp(payer.publicKey(), wallet, PLAN.walletFunding),
    )
    landed('fundWallet', funded)

    // 6. rule
    begin('rule', 'The owner key signs add_context_rule for the agent key.')
    const ownerW: WalletSigner = { wallet, key: owner, ruleId: 0 }
    const ruleTx = await chain.walletInvoke(payer, ownerW, (auth) =>
      walletCallOp(
        wallet,
        'add_context_rule',
        agentRuleArgs(
          agent,
          [merchant, LISTED_POISONER],
          PLAN.budget,
          PLAN.periodLedgers,
        ),
        auth,
      ),
    )
    landed('rule', ruleTx)
    const rule = ruleTx.returnValue
      ? (scValToNative(ruleTx.returnValue) as { id?: number })
      : undefined
    if (rule?.id === undefined)
      throw new Unexpected('add_context_rule returned no rule id.')
    const ruleId = Number(rule.id)
    const stored = scValToNative(
      await chain.readCall(wallet, 'get_context_rule', [
        xdr.ScVal.scvU32(ruleId),
      ]),
    ) as { policies: Array<string> }
    const order = enforcementOrder(AGENT_POLICY_ORDER)
    if (stored.policies.join() !== order.join()) {
      throw new Unexpected(
        `The stored policy order is ${stored.policies.join(', ')}, expected ${order.join(', ')}.`,
      )
    }
    emit({ type: 'wallet', wallet, ruleId, policies: stored.policies })

    const agentW: WalletSigner = { wallet, key: agent, ruleId }
    const pay =
      (dest: string, amount: bigint) =>
      (auth?: Array<xdr.SorobanAuthorizationEntry>) =>
        transferOp(wallet, dest, amount, auth)

    // 7. payMerchant
    begin('payMerchant')
    landed(
      'payMerchant',
      await chain.walletInvoke(payer, agentW, pay(merchant, PLAN.pay.merchant)),
    )

    // 8 to 10. refusals, simulated only
    const refuse = async (id: StepId, dest: string, amount: bigint) => {
      const def = STEPS.find((s) => s.id === id)
      if (!def || def.expect.kind !== 'refuse')
        throw new Error(`step ${id} is not a refusal`)
      const want = def.expect
      begin(id, 'Signing as the agent and simulating. Nothing is submitted.')
      const sim = await chain.simulateWalletCall(
        payer,
        agentW,
        pay(dest, amount),
      )
      if (!sim.rejected) {
        throw new Unexpected(
          'The simulation allowed the payment. Nothing was submitted.',
        )
      }
      const hit = sim.errors.find(
        (e) => e.contract === want.contract && e.code === want.code,
      )
      if (!hit) {
        const got = sim.errors.at(0)
        step({
          id,
          status: 'failed',
          observed: got ? { contract: got.contract, code: got.code } : null,
        })
        const gotText = got ? `#${got.code} from ${got.contract}` : sim.message
        throw new Unexpected(
          `Expected #${want.code} from ${want.contract}, got ${gotText}.`,
        )
      }
      step({
        id,
        status: 'refused',
        refusal: {
          contract: want.contract,
          code: want.code,
          name: want.name,
          simulated: true,
          recordedTx: RECORDED_REFUSALS[want.code] ?? '',
        },
      })
    }
    await refuse('payPoisoner', LISTED_POISONER, PLAN.pay.poisoner)
    await refuse('overBudget', merchant, PLAN.pay.overBudget)
    await refuse('payStranger', stranger, PLAN.pay.stranger)

    // 11. approve
    begin('approve', 'The owner key signs add_recipient on the allowlist.')
    const approved = await chain.walletInvoke(payer, ownerW, (auth) =>
      addRecipientOp(wallet, ruleId, newcomer, auth),
    )
    landed('approve', approved)
    const list = scValToNative(
      await chain.readCall(CONTRACTS.allowlist.id, 'recipients', [
        addr(wallet),
        xdr.ScVal.scvU32(ruleId),
      ]),
    ) as Array<string>
    if (!list.includes(newcomer))
      throw new Unexpected(
        'The newcomer is not on the allowlist after approval.',
      )

    // 12. payNewcomer
    begin('payNewcomer')
    landed(
      'payNewcomer',
      await chain.walletInvoke(payer, agentW, pay(newcomer, PLAN.pay.newcomer)),
    )

    emit({
      type: 'done',
      summary: {
        feesStroops: fees.toString(),
        txs,
        seconds: Math.round((Date.now() - started) / 1000),
        wallet,
      },
    })
  } catch (e) {
    const spent = { feesStroops: fees.toString(), txs }
    if (e instanceof ChainError) {
      // A transaction that reached the chain and failed still cost its fee.
      if (e.hash) {
        spent.feesStroops = (fees + (e.feeCharged ?? 0n)).toString()
        spent.txs = txs + 1
      }
      emit({
        type: 'error',
        stepId: current,
        code: e.code,
        message: e.message.slice(0, 300),
        hash: e.hash,
        spent,
      })
    } else {
      emit({
        type: 'error',
        stepId: current,
        code: 'UNEXPECTED_OUTCOME',
        message: e instanceof Error ? e.message.slice(0, 300) : 'Unknown error',
        spent,
      })
    }
  } finally {
    inFlight = false
  }
}
