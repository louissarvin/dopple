import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ShieldCheck } from 'lucide-react'
import { motion, useScroll, useTransform } from 'motion/react'
import type { IconName } from '@/components/ui/Icon'
import { loop, spring, stagger } from '@/config/motion'
import Mark from '@/components/brand/Mark'
import Glow from '@/components/fx/Glow'
import Icon from '@/components/ui/Icon'
import GradientBand from '@/components/fx/GradientBand'
import Reveal from '@/components/fx/Reveal'
import {
  useInViewport,
  usePrefersReducedMotion,
} from '@/components/fx/useInViewport'
import Address from '@/components/ui/Address'
import ExternalLink from '@/components/ui/ExternalLink'
import Panel, { Container } from '@/components/ui/Panel'
import { Skeleton } from '@/components/ui/States'
import VerdictBadge from '@/components/ui/VerdictBadge'
import { POLICY_REJECTS } from '@/data/policyErrors'
import { useEvents, useStats } from '@/hooks/useDoppelData'
import { contractUrl, deployments } from '@/lib/deployments'
import { shortAddress } from '@/utils/address'
import { cnm } from '@/utils/style'
import { formatInt } from '@/utils/time'

function useLoop(length: number, ms: number) {
  const { ref, visible } = useInViewport<HTMLDivElement>()
  const reduced = usePrefersReducedMotion()
  const [i, setI] = useState(0)
  useEffect(() => {
    if (!visible || reduced || length < 2) return
    const t = window.setInterval(() => setI((n) => (n + 1) % length), ms)
    return () => window.clearInterval(t)
  }, [visible, reduced, length, ms])
  return { ref, i }
}

export default function Layers() {
  const row = useRef<HTMLDivElement>(null)
  const rowWrap = useRef<HTMLDivElement>(null)
  const [dealt, setDealt] = useState(false)
  const reduced = usePrefersReducedMotion()
  const [edges, setEdges] = useState({ l: false, r: true })

  const measure = useCallback(() => {
    const el = row.current
    if (!el) return
    setEdges({
      l: el.scrollLeft > 16,
      r: el.scrollLeft + el.clientWidth < el.scrollWidth - 4,
    })
  }, [])
  useEffect(() => {
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [measure])

  // Phantom-style scroll progress: the sticky headline fades and eases back as the cards rise over it.
  const { scrollYProgress } = useScroll({
    target: rowWrap,
    offset: ['start 0.9', 'start 0.45'],
  })
  const headOpacity = useTransform(scrollYProgress, [0, 1], [1, 0])
  // Same style keys on server and client; reduced motion only flattens the ranges.
  const headY = useTransform(scrollYProgress, [0, 1], [0, reduced ? 0 : -24])
  const headScale = useTransform(
    scrollYProgress,
    [0, 1],
    [1, reduced ? 1 : 0.97],
  )

  // Deal the cards out once when the row is a quarter visible.
  useEffect(() => {
    const el = row.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setDealt(true)
          io.disconnect()
        }
      },
      { threshold: 0.25 },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])

  const step = (dir: 1 | -1) =>
    row.current?.scrollBy({
      left: dir * (row.current.clientWidth * 0.7),
      behavior: 'smooth',
    })

  return (
    <Panel
      tone="dark"
      backdrop={<GradientBand tone="dark" from="top" origin={[0.5, 1]} />}
    >
      <Container className="pt-16 pb-24 md:pt-24 md:pb-32">
        <div className="relative">
          <motion.div
            style={{ opacity: headOpacity, y: headY, scale: headScale }}
            className="sticky top-[calc(50svh-130px)] z-0 mx-auto max-w-[820px] text-center will-change-[opacity,transform]"
          >
            <p className="t-eyebrow mb-4">How it plugs in</p>
            <Reveal
              className="t-display"
              text="One rule, wherever money moves"
              glyph={
                <Mark
                  mode="loop"
                  className="ml-[0.1em] h-[0.78em] w-[0.98em] align-[-0.05em]"
                />
              }
            />
            <p className="t-lead mx-auto mt-5 max-w-[48ch]">
              The same matching rule runs in the wallet, inside the account on
              chain, against a shared threat list, in scripts and in agents.
            </p>
          </motion.div>

          <div ref={rowWrap} className="relative z-10 mt-[28svh]">
            <div className="mb-4 flex items-center justify-end gap-2">
              <RowButton
                label="Previous"
                disabled={!edges.l}
                onClick={() => step(-1)}
              />
              <RowButton
                label="Next"
                disabled={!edges.r}
                onClick={() => step(1)}
                next
              />
            </div>
            <div
              ref={row}
              onScroll={measure}
              data-fl={edges.l ? '1' : '0'}
              data-fr={edges.r ? '1' : '0'}
              tabIndex={0}
              role="region"
              aria-label="Where Doppel runs"
              className="snap-row scrollbar-none scroll-px-5 md:scroll-px-12 -mx-5 flex snap-x snap-mandatory gap-4 overflow-x-auto px-5 py-px md:-mx-12 md:px-12"
            >
              {CARDS.map((c, i) => (
                <motion.div
                  key={c.title}
                  initial={false}
                  animate={dealt || reduced ? 'shown' : 'stacked'}
                  variants={{
                    // Cards start stacked on the first slot, fanned 24px apart, and spring out.
                    stacked: {
                      x: `${(-i * 97.7).toFixed(1)}%`,
                      y: i * 4,
                      rotate: i * 1.2,
                      opacity: 1,
                      scale: 1 - i * 0.015,
                      zIndex: CARDS.length - i,
                    },
                    shown: {
                      x: '0%',
                      y: 0,
                      rotate: 0,
                      opacity: 1,
                      scale: 1,
                      zIndex: CARDS.length - i,
                      transitionEnd: { zIndex: 0 },
                      transition: reduced
                        ? { duration: 0 }
                        : { ...spring.deal, delay: i * stagger.deal },
                    },
                  }}
                  className="w-[min(340px,82%)] shrink-0 snap-start"
                >
                  <LayerCard
                    title={c.title}
                    body={c.body}
                    demo={c.demo}
                    icon={c.icon}
                  />
                </motion.div>
              ))}
            </div>
          </div>
        </div>
      </Container>
    </Panel>
  )
}

function RowButton({
  label,
  disabled,
  onClick,
  next,
}: {
  label: string
  disabled: boolean
  onClick: () => void
  next?: boolean
}) {
  const Icon = next ? ChevronRight : ChevronLeft
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-10 place-items-center rounded-full bg-accent-soft text-fg-1 transition-opacity duration-(--dur-base) disabled:opacity-35"
    >
      <Icon className="size-5" aria-hidden />
    </button>
  )
}

const CARDS = [
  {
    title: 'Wallet guard',
    icon: 'wallet' as const,
    body: 'Wrap any Stellar Wallets Kit module. Every recipient in the transaction is checked before the wallet is asked to sign.',
    demo: <GuardDemo />,
  },
  {
    title: 'On-chain policy',
    icon: 'policy' as const,
    body: 'A smart account policy that can only say no. Even a compromised front end cannot push a lookalike payment through.',
    demo: <PolicyDemo />,
  },
  {
    title: 'Threat registry',
    icon: 'registry' as const,
    body: 'Confirmed poisoners are published to a shared Soroban contract anyone can read for free, so one catch protects everyone.',
    demo: <RegistryDemo />,
  },
  {
    title: 'Stellar CLI',
    icon: 'cli' as const,
    body: 'stellar doppel check returns the verdict as an exit code, so scripts and agents can gate a transfer on it.',
    demo: <CliDemo />,
  },
  {
    title: 'Agent payments',
    icon: 'agent' as const,
    body: 'The x402 and MPP guards abort before the signer is ever called, so an agent cannot be talked into a lookalike.',
    demo: <AgentDemo />,
  },
] as const

function LayerCard({
  title,
  body,
  demo,
  icon,
}: {
  title: string
  body: string
  demo: React.ReactNode
  icon: IconName
}) {
  return (
    <article className="hair group relative isolate flex h-full flex-col overflow-hidden rounded-[24px] bg-[#2f1550] p-3 transition-transform duration-(--dur-med) ease-(--ease-expo) motion-safe:[@media(hover:hover)]:hover:-translate-y-1">
      <Glow at="br" />
      <div className="h-[248px] overflow-hidden rounded-[16px] bg-ink ring-1 ring-line">
        {demo}
      </div>
      <div className="flex items-start justify-between gap-3 px-3 pt-5 pb-3">
        <div>
          <h3 className="text-[20px] font-[480] tracking-[-0.025em] text-fg-1">
            {title}
          </h3>
          <p className="mt-2 text-[15px] leading-[1.5] text-fg-2">{body}</p>
        </div>
        <Icon name={icon} size={52} float className="-mt-1" />
      </div>
    </article>
  )
}

function GuardDemo() {
  const events = useEvents({ limit: 12 })
  const items = events.data?.pages[0]?.items ?? []
  const { ref, i } = useLoop(Math.max(items.length, 1), loop.guard)
  const ev = items.at(i % Math.max(items.length, 1))
  const [stage, setStage] = useState(0)
  useEffect(() => {
    setStage(0)
    const t = window.setTimeout(() => setStage(1), loop.guardCheck)
    return () => window.clearTimeout(t)
  }, [ev?.id])

  if (events.isPending) return <Skeleton className="m-4 h-[216px] rounded-xl" />
  if (!ev)
    return (
      <p className="grid h-full place-items-center px-6 text-center text-[14px] text-fg-3">
        Live events are offline, so there is no recipient to check.
      </p>
    )

  return (
    <div ref={ref} className="flex h-full flex-col justify-between p-4">
      <div className="rounded-xl bg-surface p-3.5 ring-1 ring-line">
        <p className="text-[12px] text-fg-3">Sign transaction</p>
        <p className="mt-2 text-[12px] text-fg-3">To</p>
        <Address
          value={ev.poisoner}
          pre={ev.pre}
          suf={ev.suf}
          short
          className="text-[15px] text-fg-1"
        />
      </div>
      <div
        className={cnm(
          'flex items-center justify-between gap-3 rounded-xl px-3.5 py-3 ring-1 transition-colors duration-(--dur-phase)',
          stage === 0 ? 'bg-surface ring-line' : 'bg-block-bg ring-block/40',
        )}
        aria-live="polite"
      >
        <div className="min-w-0 text-[13px] leading-[1.35]">
          {stage === 0 ? (
            <span className="text-fg-2">Doppel is checking the recipient</span>
          ) : (
            <>
              <span className="text-fg-1">
                Imitates {shortAddress(ev.imitates)}
              </span>
              <br />
              <span className="text-fg-3">Wallet was never asked to sign</span>
            </>
          )}
        </div>
        {stage === 0 ? (
          <span
            aria-hidden
            className="size-4 shrink-0 rounded-full border-2 border-fg-4 border-t-transparent"
            style={{ animation: 'spin 0.8s linear infinite' }}
          />
        ) : (
          <VerdictBadge verdict="BLOCK" size="sm" />
        )}
      </div>
    </div>
  )
}

function PolicyDemo() {
  const { ref, i } = useLoop(POLICY_REJECTS.length, loop.policy)
  const r = POLICY_REJECTS[i]
  return (
    <div
      ref={ref}
      className="flex h-full flex-col justify-between p-4 font-mono text-[12.5px] leading-[1.7]"
    >
      <div className="text-fg-3">
        <p>
          account.<span className="text-fg-1">execute</span>(transfer)
        </p>
        <p className="pl-3">{'\u2514'} doppel_policy.enforce</p>
      </div>
      <div
        key={r.code}
        className="rounded-xl bg-block-bg p-3.5 ring-1 ring-block/40 fade-in"
      >
        <p className="text-block">Error(Contract, #{r.code})</p>
        <p className="mt-1 text-fg-1">{r.name}</p>
        <p className="mt-0.5 font-sans text-[13px] text-fg-2">{r.note}</p>
      </div>
      <p className="font-sans text-[12px] text-fg-3">
        Transaction fails on chain. Nothing moves.
      </p>
    </div>
  )
}

function RegistryDemo() {
  const { data, isPending, isError } = useStats()
  return (
    <div className="flex h-full flex-col justify-between p-5">
      <div className="flex items-center gap-2 text-[13px] text-fg-3">
        <ShieldCheck className="size-4 text-go" aria-hidden />
        is_listed(address) is a free read
      </div>
      <div>
        {isPending ? (
          <Skeleton className="h-12 w-32" />
        ) : isError ? (
          <p className="text-[14px] text-fg-3">Registry counts are offline.</p>
        ) : (
          <>
            <p className="text-[56px] leading-none font-[550] tracking-[-0.05em] text-fg-1 tabular">
              {data.registry.onChain
                ? formatInt(data.registry.onChain.listed)
                : '\u2014'}
            </p>
            <p className="mt-2 text-[14px] text-fg-2">
              {data.registry.onChain
                ? data.registry.onChain.exact
                  ? `Addresses listed on the testnet registry now (ledger ${formatInt(data.registry.onChain.ledger)})`
                  : 'At least this many addresses are listed on the testnet registry now'
                : 'Counting listings from the testnet registry'}
            </p>
          </>
        )}
      </div>
      <p className="text-[13px] text-fg-3">
        Contract{' '}
        <ExternalLink href={contractUrl(deployments.registry.id)}>
          {shortAddress(deployments.registry.id, 5)}
        </ExternalLink>
      </p>
    </div>
  )
}

const EXITS = [
  { code: 0, verdict: 'GO', note: 'Safe to send' },
  { code: 10, verdict: 'WARN', note: 'Needs --confirm-warn' },
  { code: 20, verdict: 'BLOCK', note: 'Transfer always refuses' },
] as const

function CliDemo() {
  const { ref, i } = useLoop(EXITS.length, loop.cli)
  return (
    <div
      ref={ref}
      className="flex h-full flex-col justify-between p-4 font-mono text-[12.5px]"
    >
      <p className="text-fg-2">
        <span className="text-fg-4">$</span> stellar doppel check{' '}
        <span className="text-fg-1">&lt;destination&gt;</span>
      </p>
      <ul className="flex flex-col gap-2">
        {EXITS.map((e, n) => (
          <li
            key={e.code}
            className={cnm(
              'flex items-center justify-between rounded-xl px-3.5 py-2.5 ring-1 transition-[background-color,opacity] duration-(--dur-med)',
              n === i
                ? 'bg-surface opacity-100 ring-line-strong'
                : 'opacity-50 ring-line',
            )}
          >
            <span className="text-fg-1">exit {e.code}</span>
            <VerdictBadge verdict={e.verdict} size="sm" />
          </li>
        ))}
      </ul>
      <p className="font-sans text-[12px] text-fg-3">{EXITS[i]?.note}</p>
    </div>
  )
}

function AgentDemo() {
  const events = useEvents({ limit: 12 })
  const items = events.data?.pages[0]?.items ?? []
  const { ref, i } = useLoop(Math.max(items.length, 1), loop.agent)
  const ev = items.at(i % Math.max(items.length, 1))
  return (
    <div
      ref={ref}
      className="flex h-full flex-col justify-between p-4 font-mono text-[12.5px] leading-[1.7]"
    >
      <p className="text-fg-3">
        x402 payTo{' '}
        <span className="text-fg-1">
          {ev ? shortAddress(ev.poisoner) : 'recipient'}
        </span>
      </p>
      <div
        key={ev?.id}
        className="fade-in rounded-xl bg-block-bg p-3.5 ring-1 ring-block/40"
      >
        <p className="text-block">Payment creation aborted</p>
        <p className="mt-1 text-fg-1">DOPPEL_BLOCKED</p>
      </div>
      <p className="font-sans text-[12px] text-fg-3">
        Signer calls: 0. Nothing was signed.
      </p>
    </div>
  )
}
