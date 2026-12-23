import type { ReactNode } from 'react'
import { Skeleton } from '@/components/ui/States'
import { cnm } from '@/utils/style'

export interface StatItem {
  label: string
  value: ReactNode
  note?: string
}

/** Definition-list row with hairline dividers, the number carries the accent. */
export function StatRow({
  items,
  className,
}: {
  items: Array<StatItem>
  className?: string
}) {
  return (
    <dl
      className={cnm(
        'grid grid-cols-2 gap-x-4 divide-line [&>div]:py-4 md:grid-flow-col md:auto-cols-fr md:divide-x md:[&>div]:px-8 md:[&>div]:py-6 md:[&>div:first-child]:pl-0',
        className,
      )}
    >
      {items.map((s) => (
        <div key={s.label} className="flex flex-col gap-1">
          <dd className="order-1 text-[30px] leading-[1.1] md:text-[40px] font-[550] tracking-[-0.04em] text-accent-text tabular">
            {s.value}
          </dd>
          <dt className="order-2 text-[15px] text-fg-2">{s.label}</dt>
          {s.note ? (
            <p className="order-3 text-[13px] text-fg-3">{s.note}</p>
          ) : null}
        </div>
      ))}
    </dl>
  )
}

export function StatValue({
  pending,
  error,
  children,
}: {
  pending: boolean
  error: boolean
  children: ReactNode
}) {
  if (pending) return <Skeleton className="mt-1 h-9 w-24" />
  if (error)
    return (
      <span className="text-fg-4" title="Feed unreachable">
        {'\u2013'}
      </span>
    )
  return <>{children}</>
}
