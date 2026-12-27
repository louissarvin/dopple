import { Ban, Check, Loader, Minus, X } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Row } from '@/lib/agent/runState'
import type { StepDef } from '@/lib/agent/steps'
import ExternalLink from '@/components/ui/ExternalLink'
import { stroopsToXlm } from '@/lib/agent/steps'
import { txUrl } from '@/lib/deployments'
import { cnm } from '@/utils/style'

function Mark({ status }: { status: Row['status'] }) {
  const base = 'grid size-7 shrink-0 place-items-center rounded-full'
  switch (status) {
    case 'running':
      return (
        <span className={cnm(base, 'bg-accent-soft text-accent-text')}>
          <Loader
            className="size-4 animate-spin motion-reduce:animate-none"
            aria-hidden
          />
        </span>
      )
    case 'done':
      return (
        <span className={cnm(base, 'bg-go-bg text-go')}>
          <Check className="size-4" aria-hidden />
        </span>
      )
    case 'refused':
      return (
        <span className={cnm(base, 'bg-block-bg text-block')}>
          <Ban className="size-4" aria-hidden />
        </span>
      )
    case 'failed':
      return (
        <span className={cnm(base, 'bg-block-bg text-block')}>
          <X className="size-4" aria-hidden />
        </span>
      )
    case 'skipped':
      return (
        <span className={cnm(base, 'bg-sunken text-fg-4')}>
          <Minus className="size-4" aria-hidden />
        </span>
      )
    default:
      return (
        <span className={cnm(base, 'bg-sunken ring-1 ring-line ring-inset')} />
      )
  }
}

const STATUS_WORD: Record<Row['status'], string> = {
  pending: 'Waiting',
  running: 'Running',
  done: 'Done',
  refused: 'Refused',
  failed: 'Failed',
  skipped: 'Skipped',
}

interface StepRowProps {
  n: number
  def: StepDef
  row: Row
  note?: ReactNode
  /** Plain sentence shown when this row failed. */
  failure?: string
  /** Hash of a transaction that failed on chain, when the step has no landed tx. */
  failureHash?: string
}

export default function StepRow({
  n,
  def,
  row,
  note,
  failure,
  failureHash,
}: StepRowProps) {
  const { step } = row
  const refuse = def.expect.kind === 'refuse' ? def.expect : null
  return (
    <li
      data-step={def.id}
      data-status={row.status}
      className={cnm(
        'flex gap-3 rounded-2xl px-3 py-3 ring-1 transition-colors duration-(--dur-base)',
        row.status === 'running'
          ? 'bg-accent-soft ring-line-strong'
          : 'ring-transparent',
        row.status === 'skipped' && 'opacity-60',
      )}
    >
      <Mark status={row.status} />
      <div className="min-w-0 flex-1">
        <p className="text-[15px] leading-[1.45] font-[480] tracking-[-0.01em] text-fg-1">
          <span className="mr-2 font-mono text-[12px] text-fg-4">
            {String(n).padStart(2, '0')}
          </span>
          {def.title}
          <span className="sr-only">. {STATUS_WORD[row.status]}</span>
        </p>

        {refuse && row.status === 'pending' ? (
          <p className="mt-1 text-[13px] text-fg-3">
            Expected: refused with{' '}
            <span className="font-mono text-block">#{refuse.code}</span>{' '}
            {refuse.name} by the {refuse.by}.
          </p>
        ) : null}

        {note ? (
          <p className="mt-1.5 max-w-[62ch] text-[13px] leading-[1.55] text-fg-3">
            {note}
          </p>
        ) : null}

        {row.status === 'running' && step?.detail ? (
          <p className="mt-1 text-[13px] text-accent-text">{step.detail}</p>
        ) : null}
        {row.status === 'done' && step?.detail ? (
          <p className="mt-1 text-[13px] text-fg-3">{step.detail}</p>
        ) : null}

        {row.status === 'done' && step?.tx ? (
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-fg-3">
            <span>
              Landed. Fee {stroopsToXlm(BigInt(step.tx.feeCharged))} XLM.
            </span>
            <ExternalLink href={step.tx.url}>View transaction</ExternalLink>
          </p>
        ) : null}

        {step?.links?.map((l) => (
          <p key={l.url} className="mt-1 text-[13px]">
            <ExternalLink href={l.url}>{l.label}</ExternalLink>
          </p>
        ))}

        {row.status === 'refused' && step?.refusal ? (
          <div className="mt-2 flex flex-col gap-1.5 text-[13px]">
            <p>
              <span className="mr-2 rounded-full bg-block-bg px-2.5 py-0.5 text-[12px] font-[500] text-block">
                Refused in simulation, not submitted
              </span>
              <span className="font-mono text-block">#{step.refusal.code}</span>{' '}
              <span className="text-fg-1">{step.refusal.name}</span>
              {refuse ? <span className="text-fg-3">, {refuse.by}</span> : null}
            </p>
            <p>
              <ExternalLink href={txUrl(step.refusal.recordedTx)}>
                Same refusal on chain (recorded run)
              </ExternalLink>
            </p>
          </div>
        ) : null}

        {row.status === 'failed' ? (
          <div role="alert" className="mt-1.5 text-[13px] text-block">
            <p>{failure}</p>
            {step?.tx || failureHash ? (
              <p className="mt-1">
                <ExternalLink href={step?.tx?.url ?? txUrl(failureHash ?? '')}>
                  View transaction
                </ExternalLink>
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  )
}
