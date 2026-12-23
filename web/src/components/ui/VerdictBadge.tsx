import { Check, OctagonX, TriangleAlert } from 'lucide-react'
import { cnm } from '@/utils/style'

export type VerdictValue = 'GO' | 'WARN' | 'BLOCK'

const styles: Record<VerdictValue, { cls: string; label: string }> = {
  GO: { cls: 'bg-go-bg text-go', label: 'Go' },
  WARN: { cls: 'bg-warn-bg text-warn', label: 'Warn' },
  BLOCK: { cls: 'bg-block-bg text-block', label: 'Block' },
}

const icons = { GO: Check, WARN: TriangleAlert, BLOCK: OctagonX } as const

/** Verdict pill. BLOCK and WARN emit a slow ring pulse so a flagged row reads at a glance. */
export default function VerdictBadge({
  verdict,
  size = 'md',
  pulse = false,
  className,
}: {
  verdict: VerdictValue
  size?: 'sm' | 'md' | 'lg'
  pulse?: boolean
  className?: string
}) {
  const Icon = icons[verdict]
  const s = styles[verdict]
  return (
    <span
      className={cnm(
        'relative inline-flex items-center gap-1.5 rounded-full font-[550] tracking-[-0.01em]',
        size === 'sm' && 'h-6 px-2.5 text-[12px]',
        size === 'md' && 'h-8 px-3.5 text-[14px]',
        size === 'lg' && 'h-11 px-5 text-[18px]',
        s.cls,
        className,
      )}
    >
      {pulse && verdict !== 'GO' ? (
        <span
          aria-hidden
          className={cnm('absolute inset-0 rounded-full', s.cls)}
          style={{ animation: 'pulse-ring 1.5s ease-out infinite' }}
        />
      ) : null}
      {verdict === 'GO' ? (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.4}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={cnm(size === 'lg' ? 'size-5' : 'size-3.5')}
          aria-hidden
        >
          <path
            d="M5 12.5l4.5 4.5L19 7.5"
            pathLength={1}
            className="check-draw"
          />
        </svg>
      ) : (
        <Icon
          className={cnm(size === 'lg' ? 'size-5' : 'size-3.5')}
          strokeWidth={2.4}
          aria-hidden
        />
      )}
      <span className="relative">{s.label.toUpperCase()}</span>
    </span>
  )
}
