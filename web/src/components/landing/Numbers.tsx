import { useEffect, useState } from 'react'
import type { Stats } from '@/lib/schemas'
import { useInViewport } from '@/components/fx/useInViewport'
import { cnm } from '@/utils/style'
import GradientBand from '@/components/fx/GradientBand'
import Rise from '@/components/fx/Rise'
import Card from '@/components/ui/Card'
import SectionHead from '@/components/ui/SectionHead'
import Panel, { Container } from '@/components/ui/Panel'
import { Skeleton } from '@/components/ui/States'
import { VERIFIED_LOSSES } from '@/data/verified'
import { useStats } from '@/hooks/useDoppelData'
import RollNumber from '@/components/ui/RollNumber'
import { formatInt } from '@/utils/time'

export default function Numbers() {
  const { data, isPending, isError } = useStats()
  const live = (pick: (s: Stats) => number) =>
    isPending ? (
      <Skeleton className="h-8 w-24" />
    ) : data ? (
      <RollNumber value={pick(data)} />
    ) : (
      '\u2013'
    )

  return (
    <Panel
      pageTheme="dark"
      tone="light"
      backdrop={<GradientBand tone="light" origin={[0.5, 0]} />}
    >
      <Container className="py-24 md:py-32">
        <div className="max-w-[720px]">
          <SectionHead
            eyebrow="Real numbers"
            title="Not a demo dataset. This is what the indexer sees."
            lead="Live counts come from the Doppel feed. Loss figures are rebuilt from raw ledgers in the public Stellar data lake, with every hash checked."
          />
        </div>

        <div className="mt-14 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          <NumberCard
            value={live((s) => s.events.total)}
            label="Lookalike events indexed"
            note="Payments from an address that imitates one the target already used"
          />
          <NumberCard
            value={live((s) => s.poisoners.total)}
            label="Poisoner addresses"
            note={
              data
                ? `${formatInt(data.poisoners.active24h)} active in the last 24 hours`
                : undefined
            }
          />
          <NumberCard
            value={live((s) => s.campaigns)}
            label="Campaigns"
            note="Poisoners grouped by the account that funds them"
          />
          <NumberCard
            value={live((s) => s.targets24h)}
            label="Wallets targeted in 24 hours"
          />
          <NumberCard
            value={`${VERIFIED_LOSSES.xlm} XLM`}
            label={`Losses verified, ${VERIFIED_LOSSES.verified} of ${VERIFIED_LOSSES.operations} operations`}
            note={`${VERIFIED_LOSSES.losses} losses from ${VERIFIED_LOSSES.victims} wallets, every payment out of the ${VERIFIED_LOSSES.rings} known poisoning rings since November 2025. Each tx and amount is checked against its ledger file`}
          />
          <NumberCard
            value={`${VERIFIED_LOSSES.suffixOnly} of ${VERIFIED_LOSSES.losses}`}
            label="Losses went to suffix-only lookalikes"
            note={`A rule that needs both ends to match would have caught ${VERIFIED_LOSSES.strongOnly4x4Catches}`}
          />
        </div>
        {isError ? (
          <p className="mt-4 text-[14px] text-fg-3">
            The live feed is unreachable, so the live counters show a dash
            instead of a number.
          </p>
        ) : null}

        <Rise>
          <Breakdown />
        </Rise>
      </Container>
    </Panel>
  )
}

function NumberCard({
  value,
  label,
  note,
}: {
  value: React.ReactNode
  label: string
  note?: string
}) {
  return (
    <Card className="flex min-h-[188px] flex-col justify-between rounded-[24px] p-7 md:p-7">
      <div className="text-[36px] leading-[1.1] font-[550] tracking-[-0.04em] text-accent-text tabular">
        {value}
      </div>
      <div>
        <p className="text-[16px] font-[480] tracking-[-0.015em] text-fg-1">
          {label}
        </p>
        {note ? <p className="mt-1 text-[14px] text-fg-3">{note}</p> : null}
      </div>
    </Card>
  )
}

const LABELS: Record<string, string> = {
  LOOKALIKE: 'Lookalike address',
  MEMO_COPY: 'Copied memo',
  MUXED: 'Muxed lookalike',
  STRONG: 'First and last 4 match',
  SUFFIX: 'Last 4 match only',
}

function Bars({
  title,
  data,
  total,
}: {
  title: string
  data: Record<string, number>
  total: number
}) {
  const rows = Object.entries(data).sort((a, b) => b[1] - a[1])
  return (
    <div>
      <p className="mb-4 text-[14px] font-[480] text-fg-2">{title}</p>
      <ul className="flex flex-col gap-3">
        {rows.length === 0 ? (
          <li className="text-[14px] text-fg-3">
            Nothing in the last 24 hours.
          </li>
        ) : null}
        {rows.map(([k, n]) => (
          <li key={k}>
            <div className="mb-1.5 flex justify-between text-[14px]">
              <span className="text-fg-1">{LABELS[k] ?? k}</span>
              <span className="text-fg-3 tabular">{formatInt(n)}</span>
            </div>
            <GrowBar pct={Math.max(2, (n / Math.max(total, 1)) * 100)} />
          </li>
        ))}
      </ul>
    </div>
  )
}

function Breakdown() {
  const { data, isPending } = useStats()
  return (
    <Card icon="radar" className="mt-4 rounded-[24px] p-7 md:p-9">
      <div className="mb-8 flex flex-wrap items-baseline justify-between gap-2 pr-16">
        <h3 className="t-h3">The last 24 hours</h3>
        <p className="text-[14px] text-fg-3">
          {data ? `${formatInt(data.events.last24h)} events` : ''}
        </p>
      </div>
      {isPending ? (
        <Skeleton className="h-32" />
      ) : data ? (
        <div className="grid gap-10 md:grid-cols-2">
          <Bars
            title="By variant"
            data={data.events.byVariant24h}
            total={data.events.last24h}
          />
          <Bars
            title="By match strength"
            data={data.events.byTier24h}
            total={data.events.last24h}
          />
        </div>
      ) : (
        <p className="text-[15px] text-fg-3">
          Breakdown unavailable while the feed is offline.
        </p>
      )}
    </Card>
  )
}

/** Bar that scales in from the left once, when it first scrolls into view. */
function GrowBar({ pct }: { pct: number }) {
  const { ref, visible } = useInViewport<HTMLDivElement>()
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    if (visible) setSeen(true)
  }, [visible])
  return (
    <div ref={ref} className="h-2 overflow-hidden rounded-full bg-sunken">
      <div
        className={cnm(
          'h-full origin-left rounded-full bg-accent transition-transform duration-(--dur-draw) ease-(--ease-expo)',
          seen ? 'scale-x-100' : 'scale-x-0',
        )}
        style={{ width: `${pct}%` }}
      />
    </div>
  )
}
