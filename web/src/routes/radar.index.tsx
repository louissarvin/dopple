import { Link, createFileRoute } from '@tanstack/react-router'
import { AnimatePresence, motion } from 'motion/react'
import { RefreshCw } from 'lucide-react'
import { z } from 'zod'
import type { IconName } from '@/components/ui/Icon'
import PageShell from '@/components/layout/PageShell'
import { Chip, EventRow, Feed, LoadMore } from '@/components/radar/bits'
import Card from '@/components/ui/Card'
import ReportsFeed from '@/components/data/ReportsFeed'
import Icon from '@/components/ui/Icon'
import Address from '@/components/ui/Address'
import RollNumber from '@/components/ui/RollNumber'
import { StatRow, StatValue } from '@/components/ui/Stat'
import {
  useCampaigns,
  useEvents,
  usePoisoners,
  useStats,
} from '@/hooks/useDoppelData'
import { shortAddress } from '@/utils/address'
import { spring } from '@/config/motion'
import { cnm } from '@/utils/style'
import { formatDate, formatInt, timeAgo } from '@/utils/time'

const search = z.object({
  tab: z.enum(['events', 'campaigns', 'poisoners']).optional().catch(undefined),
  tier: z.enum(['STRONG', 'SUFFIX']).optional().catch(undefined),
  variant: z
    .enum(['LOOKALIKE', 'MEMO_COPY', 'MUXED'])
    .optional()
    .catch(undefined),
})

export const Route = createFileRoute('/radar/')({
  validateSearch: search,
  head: () => ({ meta: [{ title: 'Radar | Doppel' }] }),
  component: RadarPage,
})

const TABS = [
  ['events', 'Events', 'dust'],
  ['campaigns', 'Campaigns', 'campaign'],
  ['poisoners', 'Poisoners', 'poisoner'],
] as const satisfies ReadonlyArray<readonly [string, string, IconName]>

function RadarPage() {
  const { tab = 'events' } = Route.useSearch()
  const stats = useStats()
  const d = stats.data
  const pending = stats.isPending
  const error = stats.isError

  return (
    <PageShell
      eyebrow="Radar"
      title="Every lookalike, as it lands."
      lead="A live feed from the Doppel indexer. Open any address to see who funds it, who it targeted and the evidence on chain."
      actions={
        <p className="flex items-center gap-2 text-[13px] text-fg-3">
          <RefreshCw className="size-3.5" aria-hidden />
          {d?.latestEventAt
            ? `Latest event ${timeAgo(d.latestEventAt)}. Refreshes automatically.`
            : 'Refreshes automatically.'}
        </p>
      }
    >
      <Card className="mb-6 py-2 md:py-3">
        <StatRow
          items={[
            {
              label: 'Events in 24 hours',
              value: (
                <StatValue pending={pending} error={error}>
                  {d ? <RollNumber value={d.events.last24h} /> : null}
                </StatValue>
              ),
            },
            {
              label: 'Active poisoners',
              value: (
                <StatValue pending={pending} error={error}>
                  {d ? <RollNumber value={d.poisoners.active24h} /> : null}
                </StatValue>
              ),
            },
            {
              label: 'Wallets targeted',
              value: (
                <StatValue pending={pending} error={error}>
                  {d ? <RollNumber value={d.targets24h} /> : null}
                </StatValue>
              ),
            },
            {
              label: 'Campaigns',
              value: (
                <StatValue pending={pending} error={error}>
                  {d ? <RollNumber value={d.campaigns} /> : null}
                </StatValue>
              ),
            },
          ]}
        />
      </Card>

      <div className="mb-6">
        <ReportsFeed />
      </div>

      <div
        role="tablist"
        aria-label="Radar views"
        className="mb-4 inline-flex rounded-full bg-sunken p-1 ring-1 ring-line"
      >
        {TABS.map(([id, label, icon]) => (
          <Link
            key={id}
            to="/radar"
            search={(prev) => ({ ...prev, tab: id })}
            role="tab"
            aria-selected={tab === id}
            replace
            className={cnm(
              'group flex h-9 items-center rounded-full px-3 text-[14px] sm:px-5 font-[480] transition-colors',
              'relative transition-colors duration-(--dur-base)',
              tab === id ? 'text-fg-1' : 'text-fg-2 hover:text-fg-1',
            )}
          >
            {tab === id ? (
              <motion.span
                layoutId="radar-tab"
                transition={spring.ui}
                className="absolute inset-0 rounded-full bg-surface shadow-[0_0_0_1px_var(--line)]"
              />
            ) : null}
            <Icon
              name={icon}
              size={22}
              grey={tab !== id}
              className="relative mr-1.5 sm:mr-2"
            />
            <span className="relative">{label}</span>
          </Link>
        ))}
      </div>

      <Card>
        {tab === 'events' ? (
          <Events />
        ) : tab === 'campaigns' ? (
          <Campaigns />
        ) : (
          <Poisoners />
        )}
      </Card>
    </PageShell>
  )
}

function Events() {
  const { tier, variant } = Route.useSearch()
  const q = useEvents({
    limit: 20,
    ...(tier ? { tier } : {}),
    ...(variant ? { variant } : {}),
  })
  const items = q.data?.pages.flatMap((p) => p.items) ?? []
  return (
    <>
      <div className="mb-2 flex flex-wrap gap-2">
        <FilterLink label="All" active={!tier && !variant} />
        <FilterLink
          label="First and last match"
          active={tier === 'STRONG'}
          tier="STRONG"
        />
        <FilterLink
          label="Last match only"
          active={tier === 'SUFFIX'}
          tier="SUFFIX"
        />
        <FilterLink
          label="Memo copies"
          active={variant === 'MEMO_COPY'}
          variant="MEMO_COPY"
        />
        <FilterLink
          label="Muxed"
          active={variant === 'MUXED'}
          variant="MUXED"
        />
      </div>
      <Feed q={q} count={items.length} empty="No events match this filter yet.">
        <ul className="divide-y divide-line">
          <AnimatePresence initial={false}>
            {items.map((e) => (
              <EventRow key={e.id} e={e} animated />
            ))}
          </AnimatePresence>
        </ul>
        <LoadMore
          hasNext={q.hasNextPage}
          loading={q.isFetchingNextPage}
          onClick={() => q.fetchNextPage()}
        />
      </Feed>
    </>
  )
}

function FilterLink({
  label,
  active,
  tier,
  variant,
}: {
  label: string
  active: boolean
  tier?: 'STRONG' | 'SUFFIX'
  variant?: 'MEMO_COPY' | 'MUXED'
}) {
  return (
    <Link
      to="/radar"
      search={(prev) => ({ ...prev, tab: 'events', tier, variant })}
      replace
      aria-pressed={active}
      className={cnm(
        'inline-flex h-8 items-center rounded-full px-3.5 text-[13px] ring-1 transition-colors',
        active
          ? 'bg-accent text-accent-fg ring-transparent'
          : 'text-fg-2 ring-line [@media(hover:hover)]:hover:bg-sunken',
      )}
    >
      {label}
    </Link>
  )
}

function Campaigns() {
  const q = useCampaigns({ limit: 20 })
  const items = q.data?.pages.flatMap((p) => p.items) ?? []
  return (
    <Feed q={q} count={items.length} empty="No campaigns yet.">
      <ul className="divide-y divide-line">
        {items.map((c) => (
          <li key={c.id} className="flex flex-col gap-2 py-5">
            <Link
              to="/radar/campaign/$id"
              params={{ id: c.id }}
              className="rounded-md"
            >
              <Address
                value={c.id}
                className="[@media(hover:hover)]:hover:underline"
              />
            </Link>
            <p className="flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-fg-3">
              <span>{formatInt(c.poisoners)} poisoners</span>
              <span>{formatInt(c.events)} events</span>
              <span>{formatInt(c.targets)} targets</span>
              {c.losses > 0 ? (
                <span className="text-block">
                  {formatInt(c.losses)} losses,{' '}
                  {Number(c.lossXlm).toLocaleString('en-US', {
                    maximumFractionDigits: 2,
                  })}{' '}
                  XLM
                </span>
              ) : null}
              <span>
                active {formatDate(c.firstSeen)} to {formatDate(c.lastSeen)}
              </span>
            </p>
          </li>
        ))}
      </ul>
      <LoadMore
        hasNext={q.hasNextPage}
        loading={q.isFetchingNextPage}
        onClick={() => q.fetchNextPage()}
      />
    </Feed>
  )
}

function Poisoners() {
  const q = usePoisoners({ limit: 20 })
  const items = q.data?.pages.flatMap((p) => p.items) ?? []
  return (
    <Feed q={q} count={items.length} empty="No poisoners yet.">
      <ul className="divide-y divide-line">
        {items.map((p) => (
          <li key={p.address} className="flex flex-col gap-2 py-5">
            <Link
              to="/radar/poisoner/$address"
              params={{ address: p.address }}
              className="rounded-md"
            >
              <Address
                value={p.address}
                className="[@media(hover:hover)]:hover:underline"
              />
            </Link>
            <p className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[13px] text-fg-3">
              <span>{formatInt(p.hits)} hits</span>
              <span>last seen {timeAgo(p.lastSeen)}</span>
              {p.funder ? (
                <span>
                  funded by{' '}
                  <span className="font-mono">{shortAddress(p.funder)}</span>
                </span>
              ) : null}
              {p.campaignId ? <Chip tone="accent">in a campaign</Chip> : null}
            </p>
          </li>
        ))}
      </ul>
      <LoadMore
        hasNext={q.hasNextPage}
        loading={q.isFetchingNextPage}
        onClick={() => q.fetchNextPage()}
      />
    </Feed>
  )
}
