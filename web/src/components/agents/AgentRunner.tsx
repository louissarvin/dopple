import { useEffect, useState } from 'react'
import StepRow from './StepRow'
import type { ReactNode } from 'react'
import type { StepId } from '@/lib/agent/steps'
import { Button } from '@/components/ui/Button'
import Card from '@/components/ui/Card'
import Address from '@/components/ui/Address'
import ExternalLink from '@/components/ui/ExternalLink'
import { useAgentRunner } from '@/hooks/useAgentRunner'
import { POLICY_NAMES } from '@/lib/agent/constants'
import { enforcementOrder } from '@/lib/agent/encode'
import { STEPS, stroopsToXlm } from '@/lib/agent/steps'
import { accountUrl, contractUrl } from '@/lib/deployments'

const PLANNED_ORDER = enforcementOrder(Object.keys(POLICY_NAMES))

const NOTES: Partial<Record<StepId, ReactNode>> = {
  accounts:
    'Also creates the poisoner account on testnet if it is missing, so the transfer can be simulated.',
  payPoisoner:
    'Policies run in contract address order, and on this rule the allowlist runs first. The owner list includes the poisoner, as if pasted from a poisoned history, so the allowlist lets it through and Doppel is the policy that refuses.',
  overBudget:
    'The merchant is approved and Doppel finds nothing wrong, so the spending limit is the one that stops it. 2 of 5 XLM is already spent.',
  payStranger:
    'A fresh address that is neither listed nor a lookalike. The allowlist runs first and refuses because the owner never approved it.',
}

const ROLE_LABELS: Array<
  [
    keyof NonNullable<ReturnType<typeof useAgentRunner>['state']['roles']>,
    string,
  ]
> = [
  ['payer', 'Fee payer'],
  ['owner', 'Owner key'],
  ['agent', 'Agent key'],
  ['merchant', 'Merchant'],
  ['stranger', 'Stranger'],
  ['newcomer', 'Newcomer'],
  ['poisoner', 'Listed poisoner'],
]

function failureText(code: string, step: string, message: string): string {
  switch (code) {
    case 'FRIENDBOT_RATE_LIMITED':
      return 'Testnet friendbot is rate limiting this address. Try again in a minute. Nothing was spent.'
    case 'FRIENDBOT_DOWN':
      return 'Testnet friendbot did not answer. It may be rate limiting this address or be down. Try again in a minute. Nothing was spent.'
    case 'RPC_UNREACHABLE':
    case 'RPC_TIMEOUT':
      return `Stellar testnet RPC did not answer during "${step}". The run stopped.`
    case 'WRONG_NETWORK':
      return 'The RPC is not on testnet. The run did not start.'
    case 'TX_FAILED':
    case 'SEND_REJECTED':
      return `Testnet rejected "${step}". ${message}`
    case 'FEE_TOO_HIGH':
      return `Testnet asked for more in fees for "${step}" than this demo allows. The run stopped before signing.`
    default:
      return `${message}`
  }
}

export default function AgentRunner() {
  const { state, running, run, cancel, reset } = useAgentRunner()
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => setHydrated(true), [])

  const idle = state.phase === 'idle'
  const finished =
    state.phase === 'done' ||
    state.phase === 'failed' ||
    state.phase === 'cancelled'
  const active = STEPS.find((s) => state.rows[s.id].status === 'running')
  const stoppedAfter = [...STEPS]
    .reverse()
    .find(
      (s) =>
        state.rows[s.id].status === 'done' ||
        state.rows[s.id].status === 'refused',
    )
  const policies = state.wallet?.policies ?? PLANNED_ORDER
  const nameOf = (id: StepId) => STEPS.find((s) => s.id === id)?.title ?? id
  let n = 0

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <Card icon="agent" glow={false} className="flex flex-col gap-6">
        <div className="max-w-[56ch] pr-16">
          <h2 className="t-h3">Run it in your browser</h2>
          <p className="mt-2 text-[15px] text-fg-2">
            Everything happens in this tab on Stellar testnet. Friendbot pays
            for it, there is no wallet to connect, and the keys exist only in
            this tab. A run takes about a minute.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {running ? (
            <>
              <Button disabled>
                {state.phase === 'running' ? 'Running' : 'Stopping'}
              </Button>
              {state.phase === 'running' ? (
                <Button variant="ghost" onClick={cancel}>
                  Cancel
                </Button>
              ) : null}
            </>
          ) : (
            <>
              <Button onClick={run} disabled={!hydrated}>
                {finished ? 'Run again' : 'Run on testnet'}
              </Button>
              {finished ? (
                <Button variant="ghost" onClick={reset}>
                  Clear
                </Button>
              ) : null}
            </>
          )}
        </div>

        <p role="status" aria-live="polite" className="sr-only">
          {active
            ? `${active.title}`
            : state.phase === 'done'
              ? 'The run finished.'
              : ''}
        </p>

        {state.phase === 'cancelled' ? (
          <p className="text-[14px] text-fg-2">
            {running
              ? 'Stopping. A transaction that was already sent is still being watched.'
              : `Stopped${stoppedAfter ? ` after "${stoppedAfter.title}"` : ''}. Transactions already sent are linked below.`}
          </p>
        ) : null}

        {state.phase === 'failed' && state.spent ? (
          <p className="text-[14px] text-fg-2">
            Before it stopped the run sent {state.spent.txs}{' '}
            {state.spent.txs === 1 ? 'transaction' : 'transactions'} for{' '}
            {stroopsToXlm(BigInt(state.spent.feesStroops))} XLM in testnet fees.
          </p>
        ) : null}

        {(['setup', 'scenario'] as const).map((group) => (
          <div key={group}>
            <p className="t-eyebrow mb-2">
              {group === 'setup' ? 'Setup' : 'Payments'}
            </p>
            <ol className="flex flex-col gap-1">
              {STEPS.filter((s) => s.group === group).map((def) => {
                n++
                const row = state.rows[def.id]
                const err =
                  state.error?.stepId === def.id ? state.error : undefined
                return (
                  <StepRow
                    key={def.id}
                    n={n}
                    def={def}
                    row={row}
                    note={NOTES[def.id]}
                    failureHash={err?.hash}
                    failure={
                      row.status === 'failed'
                        ? failureText(
                            err?.code ?? '',
                            nameOf(def.id),
                            err?.message ?? row.step?.detail ?? '',
                          )
                        : undefined
                    }
                  />
                )
              })}
            </ol>
          </div>
        ))}
      </Card>

      <div className="flex flex-col gap-4">
        {state.phase === 'done' && state.summary ? (
          <Card glow={false}>
            <h3 className="text-[18px] font-[480] tracking-[-0.02em] text-fg-1">
              Done in {state.summary.seconds} s
            </h3>
            <p className="mt-2 text-[14px] text-fg-2">
              {state.summary.txs} transactions and{' '}
              {stroopsToXlm(BigInt(state.summary.feesStroops))} XLM in testnet
              fees. The three refusals were simulations, so nothing was
              submitted for them. The keys existed only in this tab and are
              gone.
            </p>
            <p className="mt-3 text-[14px]">
              <ExternalLink href={contractUrl(state.summary.wallet)}>
                The wallet on stellar.expert
              </ExternalLink>
            </p>
          </Card>
        ) : null}

        <Card glow={false}>
          <h3 className="text-[18px] font-[480] tracking-[-0.02em] text-fg-1">
            Policy order on the agent rule
          </h3>
          <p className="mt-2 text-[14px] text-fg-2">
            {state.wallet
              ? 'Read back from the wallet after the rule was added.'
              : 'Worked out from the contract addresses.'}{' '}
            The first policy that refuses ends the check, so later ones never
            run.
          </p>
          <ol className="mt-4 flex flex-col gap-1.5" data-testid="policy-order">
            {policies.map((id, i) => (
              <li
                key={id}
                className="flex items-center gap-3 rounded-xl bg-sunken px-3 py-2 text-[14px]"
              >
                <span className="font-mono text-[12px] text-fg-4">{i + 1}</span>
                <span className="text-fg-1">{POLICY_NAMES[id] ?? id}</span>
              </li>
            ))}
          </ol>
        </Card>

        {state.roles ? (
          <Card glow={false}>
            <h3 className="text-[18px] font-[480] tracking-[-0.02em] text-fg-1">
              This run
            </h3>
            <dl className="mt-4 flex flex-col gap-2 text-[14px]">
              {ROLE_LABELS.map(([key, label]) => (
                <div
                  key={key}
                  className="flex items-baseline justify-between gap-4"
                >
                  <dt className="text-fg-3">{label}</dt>
                  <dd>
                    <ExternalLink href={accountUrl(state.roles![key])}>
                      <Address value={state.roles![key]} short />
                    </ExternalLink>
                  </dd>
                </div>
              ))}
              {state.wallet ? (
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="text-fg-3">Smart account</dt>
                  <dd>
                    <ExternalLink href={contractUrl(state.wallet.wallet)}>
                      <Address value={state.wallet.wallet} short />
                    </ExternalLink>
                  </dd>
                </div>
              ) : null}
            </dl>
          </Card>
        ) : null}

        {idle ? (
          <p className="px-1 text-[13px] text-fg-3">
            Refusals on this page come from enforce mode simulation: the
            wallet's policies run against current chain state and nothing is
            submitted. Each one links to the failed transaction that proves it
            on chain.
          </p>
        ) : null}
      </div>
    </div>
  )
}
