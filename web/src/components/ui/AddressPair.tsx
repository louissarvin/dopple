import type { ReactNode } from 'react'
import Address from '@/components/ui/Address'
import { cnm } from '@/utils/style'

interface RowProps {
  label: string
  value: string
  pre: number
  suf: number
  flagged?: boolean
  lit?: boolean
  meta?: ReactNode
  className?: string
}

/** One labelled address inside a wallet style list. */
export function AddressRow({
  label,
  value,
  pre,
  suf,
  flagged,
  lit = flagged,
  meta,
  className,
}: RowProps) {
  return (
    <div
      className={cnm(
        'rounded-2xl bg-surface p-4 ring-1 transition-[box-shadow,background-color] duration-(--dur-phase) ease-(--ease-expo)',
        flagged ? 'bg-block-bg ring-block/40' : 'ring-line',
        className,
      )}
    >
      <div className="mb-1.5 flex items-center justify-between gap-3 text-[13px] text-fg-3">
        <span>{label}</span>
        {meta}
      </div>
      <Address
        lit={lit}
        value={value}
        pre={pre}
        suf={suf}
        className="text-[13px] leading-[1.5] text-fg-1 sm:text-[14px]"
      />
    </div>
  )
}
