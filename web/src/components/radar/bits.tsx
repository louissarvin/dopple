import { Link } from '@tanstack/react-router'
import { motion } from 'motion/react'
import type { ReactNode } from 'react'
import type { Loss, PoisonEvent } from '@/lib/schemas'
import { dur, ease } from '@/config/motion'
import Address from '@/components/ui/Address'
import ExternalLink from '@/components/ui/ExternalLink'
import { Button } from '@/components/ui/Button'
import Icon from '@/components/ui/Icon'
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States'
import { shortAddress } from '@/utils/address'
import { publicAccountUrl, publicTxUrl } from '@/utils/explorer'
import { cnm } from '@/utils/style'
import { timeAgo } from '@/utils/time'

export function Chip({
  children,
  tone = 'neutral',
}: {
  children: ReactNode
  tone?: 'neutral' | 'block' | 'warn' | 'go' | 'accent'
}) {
  return (
    <span
      className={cnm(
        'inline-flex h-6 items-center rounded-full px-2.5 text-[12px] font-[500] whitespace-nowrap',
        tone === 'neutral' && 'bg-sunken text-fg-2',
        tone === 'accent' && 'bg-accent-soft text-accent-text',
        tone === 'block' && 'bg-block-bg text-block',
        tone === 'warn' && 'bg-warn-bg text-warn',
        tone === 'go' && 'bg-go-bg text-go',
      )}
    >
      {children}
    </span>
  )
}

const VARIANT: Record<string, string> = {
  LOOKALIKE: 'Lookalike',
  MEMO_COPY: 'Memo copy',
  MUXED: 'Muxed',
}

export function assetLabel(asset: string): string {
  return asset === 'native' ? 'XLM' : asset.split(':')[0] || asset
}

export function EventRow({
  e,
  link = true,
  animated = false,
}: {
  e: PoisonEvent
  link?: boolean
  /** Rows enter by growing in and leave by fading, for the live feed. */
  animated?: boolean
}) {
  const body = (
    <div className="flex flex-col gap-2.5 py-5">
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone={e.tier === 'STRONG' ? 'block' : 'warn'}>
          {e.tier === 'STRONG' ? 'First and last match' : 'Last match'}
        </Chip>
        <Chip>{VARIANT[e.variant] ?? e.variant}</Chip>
        <span className="text-[13px] text-fg-3">{timeAgo(e.ts)}</span>
      </div>
      <div className="text-[14px]">
        {link ? (
          <Link
            to="/radar/poisoner/$address"
            params={{ address: e.poisoner }}
            className="rounded-md focus-visible:outline-offset-4"
          >
            <Address
              value={e.poisoner}
              pre={e.pre}
              suf={e.suf}
              className="[@media(hover:hover)]:hover:underline"
            />
          </Link>
        ) : (
          <Address value={e.poisoner} pre={e.pre} suf={e.suf} />
        )}
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-fg-3">
        <span>
          imitates <Address value={e.imitates} short />
        </span>
        <span>
          target <span className="font-mono">{shortAddress(e.target)}</span>
        </span>
        <span>
          dust{' '}
          {Number(e.amount).toLocaleString('en-US', {
            maximumFractionDigits: 7,
          })}{' '}
          {assetLabel(e.asset)}
        </span>
        <ExternalLink href={publicTxUrl(e.txHash)}>tx</ExternalLink>
      </p>
    </div>
  )
  if (!animated) return <li>{body}</li>
  return (
    <motion.li
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: dur.base, ease: 'easeOut' } }}
      transition={{
        height: { duration: dur.feed, ease: ease.feed },
        opacity: { duration: dur.feed, ease: ease.feed },
      }}
      className="overflow-hidden"
    >
      {body}
    </motion.li>
  )
}

export function LossList({ losses }: { losses: Array<Loss> }) {
  if (losses.length === 0)
    return <p className="text-[15px] text-fg-3">No losses recorded.</p>
  return (
    <ul className="divide-y divide-line">
      {losses.map((l) => (
        <li
          key={l.id}
          className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-3 text-[14px]"
        >
          <span className="text-fg-1 tabular">
            {Number(l.amount).toLocaleString('en-US', {
              maximumFractionDigits: 7,
            })}{' '}
            {assetLabel(l.asset)}
            <span className="ml-2 text-fg-3">{l.kind}</span>
          </span>
          <span className="flex flex-wrap items-center gap-x-4 text-fg-3">
            victim{' '}
            <ExternalLink href={publicAccountUrl(l.victim)}>
              {shortAddress(l.victim)}
            </ExternalLink>
            <span>{timeAgo(l.ts)}</span>
            <ExternalLink href={publicTxUrl(l.txHash)}>tx</ExternalLink>
          </span>
        </li>
      ))}
    </ul>
  )
}

interface FeedState {
  isPending: boolean
  isError: boolean
  error: Error | null
  refetch: () => unknown
  isRefetching: boolean
}

/** Pending, error and empty handling for a list. Renders children only when there is something to show. */
export function Feed({
  q,
  empty,
  count,
  children,
}: {
  q: FeedState
  empty: string
  count: number
  children: ReactNode
}) {
  if (q.isPending)
    return (
      <div className="flex flex-col gap-4 py-5">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-14" />
        ))}
      </div>
    )
  if (q.isError)
    return (
      <ErrorState
        message={q.error?.message}
        onRetry={() => q.refetch()}
        retrying={q.isRefetching}
      />
    )
  if (count === 0)
    return (
      <EmptyState title={empty} icon={<Icon name="radar" size={64} float />} />
    )
  return <>{children}</>
}

export function LoadMore({
  hasNext,
  loading,
  onClick,
}: {
  hasNext: boolean
  loading: boolean
  onClick: () => void
}) {
  if (!hasNext) return null
  return (
    <div className="flex justify-center pt-4">
      <Button variant="soft" onClick={onClick} disabled={loading}>
        {loading ? 'Loading' : 'Load more'}
      </Button>
    </div>
  )
}
