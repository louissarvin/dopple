import { Check, Wallet } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import type { FindingInfo, SendOutcome } from '@/lib/send'
import type { IconName } from '@/components/ui/Icon'
import { Button } from '@/components/ui/Button'
import Card from '@/components/ui/Card'
import Address from '@/components/ui/Address'
import ExternalLink from '@/components/ui/ExternalLink'
import { Skeleton } from '@/components/ui/States'
import VerdictBadge from '@/components/ui/VerdictBadge'
import { useProtectTargets } from '@/hooks/useDoppelData'
import { useProtectWallet } from '@/hooks/useProtectWallet'
import { shortAddress } from '@/utils/address'
import { cnm } from '@/utils/style'

type Pick = 'poisoner' | 'safe' | 'custom'

export default function Tryit() {
  const wallet = useProtectWallet()
  const targets = useProtectTargets()
  const [pick, setPick] = useState<Pick>('poisoner')
  const [custom, setCustom] = useState('')
  const [amount, setAmount] = useState('1')
  const [formError, setFormError] = useState<string | null>(null)

  const poisoner = targets.data?.poisoner ?? null
  const safe = targets.data?.safe ?? null
  const recipient =
    pick === 'poisoner' ? poisoner : pick === 'safe' ? safe : custom.trim()

  const step2: StepState = !wallet.address
    ? 'todo'
    : recipient
      ? 'done'
      : 'active'
  const step3: StepState =
    !wallet.address || !recipient
      ? 'todo'
      : wallet.outcome?.status === 'submitted'
        ? 'done'
        : 'active'

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!recipient) {
      setFormError('Pick a recipient first.')
      return
    }
    setFormError(null)
    void wallet.send({ recipient, amountXlm: amount.trim() })
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Card icon="protect" className="flex flex-col gap-6">
        <Step
          n={1}
          title="Connect a testnet wallet"
          state={wallet.address ? 'done' : 'active'}
        >
          {wallet.address ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="rounded-full bg-sunken px-3.5 py-1.5 font-mono text-[13px] text-fg-1">
                {shortAddress(wallet.address, 6)}
              </span>
              <Button
                variant="soft"
                size="sm"
                onClick={wallet.fund}
                disabled={wallet.funding}
              >
                {wallet.funding ? 'Funding' : 'Fund from faucet'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void wallet.disconnect()}
              >
                Disconnect
              </Button>
            </div>
          ) : (
            <Button
              onClick={() => void wallet.connect()}
              disabled={wallet.connecting}
            >
              <Wallet className="size-4" aria-hidden />
              {wallet.connecting ? 'Opening wallet' : 'Connect wallet'}
            </Button>
          )}
          {wallet.error ? (
            <p role="alert" className="mt-3 text-[13px] text-block">
              {wallet.error}
            </p>
          ) : null}
        </Step>

        <form onSubmit={submit} noValidate className="flex flex-col gap-6">
          <Step n={2} title="Pick who to pay" state={step2}>
            {targets.isPending ? (
              <Skeleton className="h-[116px]" />
            ) : (
              <fieldset className="flex flex-col gap-2">
                <legend className="sr-only">Recipient</legend>
                <Choice
                  id="poisoner"
                  checked={pick === 'poisoner'}
                  disabled={!poisoner}
                  onSelect={() => setPick('poisoner')}
                  title="A listed poisoner"
                  note={
                    poisoner
                      ? undefined
                      : targets.isError
                        ? 'Could not load the registry right now.'
                        : 'None is listed on the registry at the moment.'
                  }
                  address={poisoner}
                />
                <Choice
                  id="safe"
                  checked={pick === 'safe'}
                  disabled={!safe}
                  onSelect={() => setPick('safe')}
                  title="A safe account"
                  address={safe}
                />
                <Choice
                  id="custom"
                  checked={pick === 'custom'}
                  onSelect={() => setPick('custom')}
                  title="Any address"
                >
                  {pick === 'custom' ? (
                    <input
                      value={custom}
                      onChange={(e) => setCustom(e.target.value)}
                      aria-label="Custom recipient address"
                      placeholder="G..., M... or C..."
                      autoComplete="off"
                      spellCheck={false}
                      className="mt-2 h-10 w-full rounded-xl bg-sunken px-3 font-mono text-[13px] ring-1 ring-line outline-none focus:ring-2 focus:ring-accent"
                    />
                  ) : null}
                </Choice>
              </fieldset>
            )}
          </Step>

          <Step n={3} title="Send it" state={step3} last>
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex flex-col gap-1.5 text-[13px] text-fg-3">
                Amount in testnet XLM
                <input
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  inputMode="decimal"
                  autoComplete="off"
                  className="h-12 w-36 rounded-2xl bg-sunken px-4 text-[16px] text-fg-1 ring-1 ring-line outline-none focus:ring-2 focus:ring-accent"
                />
              </label>
              <Button
                type="submit"
                disabled={!wallet.address || wallet.sending || !recipient}
              >
                {wallet.sending ? 'Checking' : 'Send'}
              </Button>
            </div>
            {!wallet.address ? (
              <p className="mt-3 text-[13px] text-fg-3">
                Connect a wallet first.
              </p>
            ) : null}
            {formError ? (
              <p role="alert" className="mt-3 text-[13px] text-block">
                {formError}
              </p>
            ) : null}
          </Step>
        </form>
      </Card>

      <Outcome
        outcome={wallet.outcome}
        sending={wallet.sending}
        warning={wallet.pendingWarning}
        onAnswer={wallet.answerWarning}
      />
    </div>
  )
}

type StepState = 'todo' | 'active' | 'done'

function Step({
  n,
  title,
  state,
  last,
  children,
}: {
  n: number
  title: string
  state: StepState
  last?: boolean
  children: React.ReactNode
}) {
  return (
    <section className="relative">
      <h3 className="mb-3 flex items-center gap-3 text-[17px] font-[500] tracking-[-0.02em] text-fg-1">
        <span
          className={cnm(
            'relative z-10 grid size-6 place-items-center rounded-full text-[12px] font-[600] ring-1 transition-[background-color,color,box-shadow] duration-(--dur-base)',
            state === 'done' && 'bg-go-bg text-go ring-transparent',
            state === 'active' &&
              'bg-accent-soft text-accent-text ring-accent shadow-[inset_0_0_0_3px_var(--surface)]',
            state === 'todo' && 'text-fg-3 ring-line-strong',
          )}
        >
          {state === 'done' ? <Check className="size-3.5" aria-hidden /> : n}
        </span>
        {title}
      </h3>
      {last ? null : (
        <span
          aria-hidden
          className="absolute top-7 -bottom-3 left-3 w-px -translate-x-1/2 bg-line"
        >
          <span
            className={cnm(
              'absolute inset-0 origin-top bg-go transition-transform duration-(--dur-theme) ease-(--ease-expo)',
              state === 'done' ? 'scale-y-100' : 'scale-y-0',
            )}
          />
        </span>
      )}
      <div className="pl-9">{children}</div>
    </section>
  )
}

function Choice({
  id,
  checked,
  disabled,
  onSelect,
  title,
  note,
  address,
  children,
}: {
  id: string
  checked: boolean
  disabled?: boolean
  onSelect: () => void
  title: string
  note?: string
  address?: string | null
  children?: React.ReactNode
}) {
  return (
    <label
      className={cnm(
        'cursor-pointer rounded-2xl p-3.5 ring-1 transition-[box-shadow,background-color]',
        checked ? 'bg-accent-soft ring-2 ring-accent' : 'ring-line',
        disabled && 'cursor-not-allowed opacity-55',
      )}
    >
      <input
        type="radio"
        name="recipient"
        value={id}
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
        className="sr-only"
      />
      <span className="block text-[15px] font-[480] text-fg-1">{title}</span>
      {address ? (
        <Address
          value={address}
          className="mt-1 block text-[12px] leading-[1.5]"
        />
      ) : null}
      {note ? (
        <span className="mt-1 block text-[13px] text-fg-3">{note}</span>
      ) : null}
      {children}
    </label>
  )
}

function Outcome({
  outcome,
  sending,
  warning,
  onAnswer,
}: {
  outcome: SendOutcome | null
  sending: boolean
  warning: FindingInfo | null
  onAnswer: (proceed: boolean) => void
}) {
  const outcomeIcon: IconName = warning
    ? 'dust'
    : outcome?.status === 'blocked'
      ? 'poisoner'
      : outcome?.status === 'submitted'
        ? 'check'
        : 'protect'
  return (
    <Card
      icon={outcomeIcon}
      className="flex min-h-[320px] flex-col"
      aria-live="polite"
    >
      {warning ? (
        <div className="pop-in flex flex-1 flex-col gap-4">
          <VerdictBadge verdict="WARN" size="lg" pulse className="self-start" />
          <h3 className="t-h3">Doppel wants you to look twice</h3>
          <Reasons finding={warning} />
          <div className="mt-auto flex gap-3">
            <Button onClick={() => onAnswer(true)}>Send anyway</Button>
            <Button variant="soft" onClick={() => onAnswer(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : sending ? (
        <p className="m-auto text-fg-3">
          Checking the recipient before the wallet opens
        </p>
      ) : !outcome ? (
        <div className="m-auto max-w-[36ch] text-center text-fg-3">
          <p className="text-fg-2">The verdict shows up here.</p>
          <p className="mt-2 text-[14px]">
            A poisoner is stopped before your wallet is asked to sign. A safe
            account goes through.
          </p>
        </div>
      ) : outcome.status === 'blocked' ? (
        <div className="pop-in flex flex-col gap-4">
          <VerdictBadge
            verdict="BLOCK"
            size="lg"
            pulse
            className="self-start"
          />
          <h3 className="t-h3">Blocked before signing</h3>
          <p className="text-fg-2">
            The wallet was never asked to sign, so no transaction left your
            browser.
          </p>
          <Reasons finding={outcome.finding} />
        </div>
      ) : outcome.status === 'declined' ? (
        <div className="pop-in flex flex-col gap-4">
          <VerdictBadge verdict="WARN" size="lg" className="self-start" />
          <h3 className="t-h3">You cancelled</h3>
          <p className="text-fg-2">Nothing was signed or sent.</p>
          <Reasons finding={outcome.finding} />
        </div>
      ) : outcome.status === 'submitted' ? (
        <div className="pop-in flex flex-col gap-4">
          <VerdictBadge
            verdict={outcome.verdict}
            size="lg"
            className="self-start"
          />
          <h3 className="t-h3">Signed and submitted</h3>
          <p className="text-fg-2">
            The recipient passed every check, so the wallet signed and the
            payment landed on testnet.
          </p>
          <ExternalLink href={outcome.explorer}>
            View the transaction
          </ExternalLink>
        </div>
      ) : (
        <div role="alert" className="pop-in flex flex-col gap-3">
          <h3 className="t-h3">Nothing was sent</h3>
          <p className="text-fg-2">{outcome.message}</p>
        </div>
      )}
    </Card>
  )
}

function Reasons({ finding }: { finding: FindingInfo }) {
  return (
    <div className="flex flex-col gap-3">
      <Address
        value={finding.recipient}
        className="text-[12px] leading-[1.5]"
      />
      {finding.matched ? (
        <p className="text-[13px] text-fg-3">
          Imitates <Address value={finding.matched} short />
        </p>
      ) : null}
      <ul className="flex flex-col gap-2">
        {finding.reasons.map((r) => (
          <li
            key={r.code}
            className="rounded-2xl bg-sunken px-4 py-3 text-[14px] text-fg-1"
          >
            {r.message}
          </li>
        ))}
      </ul>
    </div>
  )
}
