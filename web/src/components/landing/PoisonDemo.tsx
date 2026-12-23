import { useEffect, useState } from 'react'
import type { PoisonEvent } from '@/lib/schemas'
import { loop } from '@/config/motion'
import GradientBand from '@/components/fx/GradientBand'
import Rise from '@/components/fx/Rise'
import {
  useInViewport,
  usePrefersReducedMotion,
} from '@/components/fx/useInViewport'
import { AddressRow } from '@/components/ui/AddressPair'
import ExternalLink from '@/components/ui/ExternalLink'
import SectionHead from '@/components/ui/SectionHead'
import Panel, { Container } from '@/components/ui/Panel'
import { ErrorState, Skeleton } from '@/components/ui/States'
import VerdictBadge from '@/components/ui/VerdictBadge'
import { useEvents } from '@/hooks/useDoppelData'
import { shortAddress } from '@/utils/address'
import { publicTxUrl } from '@/utils/explorer'
import { cnm } from '@/utils/style'
import { timeAgo } from '@/utils/time'

const STEPS = [
  {
    title: 'You pay someone you trust',
    body: 'A normal payment. It sits in your history for anyone to read.',
  },
  {
    title: 'A bot grinds a lookalike',
    body: 'It finds an address that shares your contact\u2019s first and last characters, then sends you a speck of dust.',
  },
  {
    title: 'The copy goes to the wrong place',
    body: 'Next time you copy from history, the lookalike is right there. Doppel flags it before you sign.',
  },
] as const

const PHASE_MS = loop.poisonPhases
const HOLD_MS = loop.poisonHold

function formatDelay(sec: number): string {
  if (sec < 90) return `${sec} s`
  if (sec < 5400) return `${Math.round(sec / 60)} min`
  return `${Math.round(sec / 3600)} h`
}

function assetLabel(asset: string): string {
  return asset === 'native' ? 'XLM' : asset.split(':')[0] || asset
}

export default function PoisonDemo() {
  const events = useEvents({ limit: 12 })
  const items = events.data?.pages[0]?.items ?? []
  const { ref, visible } = useInViewport<HTMLDivElement>()
  const reduced = usePrefersReducedMotion()
  const [index, setIndex] = useState(0)
  const [phase, setPhase] = useState(0)

  useEffect(() => {
    if (!visible || items.length === 0) return
    if (reduced) {
      setPhase(3)
      return
    }
    setPhase(0)
    const timers = PHASE_MS.map((ms, i) =>
      window.setTimeout(() => setPhase(i + 1), ms),
    )
    const next = window.setTimeout(
      () => setIndex((i) => (i + 1) % items.length),
      HOLD_MS,
    )
    return () => [...timers, next].forEach(window.clearTimeout)
  }, [visible, items.length, index, reduced])

  const event = items.at(index % Math.max(items.length, 1))

  return (
    <Panel
      pageTheme="dark"
      tone="light"
      backdrop={<GradientBand tone="light" origin={[0.2, 0]} />}
    >
      <Container className="grid gap-14 py-24 md:py-32 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:items-center lg:gap-16">
        <div>
          <SectionHead
            eyebrow="How poisoning works"
            title="Your own history becomes the weapon."
            lead="Wallets let you copy an address from past activity. Poisoners know that, so they plant a near copy there. The event shown here is real. It comes from the Stellar network, one of the latest our indexer caught."
          />
          <ol className="mt-10 flex flex-col gap-1">
            {STEPS.map((s, i) => {
              const active =
                phase === 0 ? i === 0 : phase < 3 ? i === 1 : i === 2
              return (
                <li
                  key={s.title}
                  className={cnm(
                    'flex gap-4 rounded-2xl p-4 transition-[background-color,opacity] duration-(--dur-phase)',
                    active ? 'bg-accent-soft' : 'opacity-60',
                  )}
                >
                  <span
                    className={cnm(
                      'mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-[12px] font-[600] ring-1 transition-colors duration-(--dur-phase)',
                      active
                        ? 'bg-accent text-accent-fg ring-transparent'
                        : 'text-fg-3 ring-line-strong',
                    )}
                  >
                    {i + 1}
                  </span>
                  <div>
                    <p className="text-[17px] font-[500] tracking-[-0.02em] text-fg-1">
                      {s.title}
                    </p>
                    <p className="mt-0.5 text-[15px] text-fg-2">{s.body}</p>
                  </div>
                </li>
              )
            })}
          </ol>
        </div>

        <Rise delay={0.1}>
          <div
            ref={ref}
            className="rounded-[28px] bg-sunken p-3 ring-1 ring-line md:p-4"
          >
            {events.isPending ? (
              <div className="flex flex-col gap-3 p-1">
                <Skeleton className="h-[92px] rounded-2xl" />
                <Skeleton className="h-[92px] rounded-2xl" />
                <Skeleton className="h-12 rounded-2xl" />
              </div>
            ) : events.isError ? (
              <ErrorState
                title="Live events are offline"
                message="The Doppel feed did not answer, so there is no real event to show right now."
                onRetry={() => events.refetch()}
                retrying={events.isRefetching}
              />
            ) : !event ? (
              <p className="p-8 text-center text-fg-3">
                No lookalike events indexed yet.
              </p>
            ) : (
              <Demo event={event} phase={phase} />
            )}
          </div>
        </Rise>
      </Container>
    </Panel>
  )
}

function Demo({ event, phase }: { event: PoisonEvent; phase: number }) {
  const scanning = phase === 2
  const flagged = phase >= 3
  const middle = 56 - event.pre - event.suf
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between px-1.5 pt-1 text-[13px] text-fg-3">
        <span>Wallet history for {shortAddress(event.target)}</span>
        <span>{timeAgo(event.ts)}</span>
      </div>

      <AddressRow
        label="Sent to"
        value={event.imitates}
        lit={flagged}
        pre={event.pre}
        suf={event.suf}
        meta={
          <ExternalLink href={publicTxUrl(event.realTxHash)}>
            payment
          </ExternalLink>
        }
      />

      <div
        className={cnm(
          'relative transition-[opacity,transform] duration-(--dur-enter) ease-(--ease-expo)',
          phase >= 1 ? 'translate-y-0 opacity-100' : 'translate-y-3 opacity-0',
        )}
      >
        <AddressRow
          label={`Received ${Number(event.amount).toLocaleString('en-US', { maximumFractionDigits: 7 })} ${assetLabel(event.asset)}, ${formatDelay(event.delaySec)} later`}
          value={event.poisoner}
          pre={event.pre}
          suf={event.suf}
          flagged={flagged}
          meta={
            <ExternalLink href={publicTxUrl(event.txHash)}>dust</ExternalLink>
          }
        />
        <span
          aria-hidden
          className={cnm(
            'pointer-events-none absolute inset-0 overflow-hidden rounded-2xl',
          )}
        >
          <span
            className={cnm(
              'absolute inset-0 [background:linear-gradient(90deg,transparent_42%,color-mix(in_srgb,var(--block)_38%,transparent)_50%,transparent_58%)] transition-[transform,opacity] ease-(--ease-quint)',
              scanning
                ? 'translate-x-full opacity-100 duration-(--dur-scan)'
                : '-translate-x-full opacity-0 duration-0',
            )}
          />
        </span>
      </div>

      <div
        className={cnm(
          'flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface px-4 py-3 ring-1 ring-line transition-opacity duration-(--dur-phase)',
          flagged ? 'opacity-100' : 'opacity-0',
        )}
        aria-live="polite"
      >
        <p className="max-w-[34ch] text-[14px] text-fg-2">
          {flagged
            ? `${event.pre} leading and ${event.suf} trailing characters match. The ${middle} in between do not.`
            : '\u00A0'}
        </p>
        {flagged ? <VerdictBadge verdict="BLOCK" pulse /> : null}
      </div>
    </div>
  )
}
