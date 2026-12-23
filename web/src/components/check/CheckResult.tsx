import { motion } from 'motion/react'
import { Check, CircleAlert, OctagonX, TriangleAlert } from 'lucide-react'
import { compareAddresses } from '@doppel/check'
import { Link } from '@tanstack/react-router'
import type { VerdictValue } from '@/components/ui/VerdictBadge'
import type { CheckResponse } from '@/lib/schemas'
import type { IconName } from '@/components/ui/Icon'
import { ease, stagger } from '@/config/motion'
import Card from '@/components/ui/Card'
import { AddressRow } from '@/components/ui/AddressPair'
import ExternalLink from '@/components/ui/ExternalLink'
import { Skeleton } from '@/components/ui/States'
import VerdictBadge from '@/components/ui/VerdictBadge'
import { useIsListed } from '@/hooks/useDoppelData'
import ThreatFacts from '@/components/data/ThreatFacts'
import { contractUrl, deployments } from '@/lib/deployments'
import { reconcileWithRegistry } from '@/lib/reconcile'
import { publicTxUrl } from '@/utils/explorer'
import { cnm } from '@/utils/style'
import { formatDate, timeAgo } from '@/utils/time'

const HEADLINE: Record<VerdictValue, { title: string; body: string }> = {
  GO: {
    title: 'No lookalike or known threat found',
    body: 'This recipient does not imitate anyone you paid and is not in the threat feed.',
  },
  WARN: {
    title: 'Pause and compare the full address',
    body: 'Something looks off. Read every character of the recipient before you send.',
  },
  BLOCK: {
    title: 'Do not send to this address',
    body: 'It imitates an address you already use, or is a known poisoner.',
  },
}

const VERDICT_ICON: Record<VerdictValue, IconName> = {
  GO: 'check',
  WARN: 'dust',
  BLOCK: 'poisoner',
}
const ICON = { GO: Check, WARN: TriangleAlert, BLOCK: OctagonX } as const
const TONE = {
  GO: 'text-go bg-go-bg',
  WARN: 'text-warn bg-warn-bg',
  BLOCK: 'text-block bg-block-bg',
} as const

interface Props {
  result: CheckResponse
  destination: string
}

export default function CheckResult({ result: feed, destination }: Props) {
  const listed = useIsListed(destination)
  const result = reconcileWithRegistry(feed, listed.data?.listed)
  const head = HEADLINE[result.verdict]
  const verdictIcon = VERDICT_ICON[result.verdict]
  // Re-run the shared matcher in the browser so the highlighted edges come from @doppel/check itself.
  const local = result.match
    ? compareAddresses(destination, result.match.address)
    : null
  const pre = local?.pre ?? result.match?.pre ?? 4
  const suf = local?.suf ?? result.match?.suf ?? 4
  const s = result.signals

  return (
    <div className="pop-in flex flex-col gap-4" aria-live="polite">
      <Card
        icon={verdictIcon}
        className={
          result.verdict === 'BLOCK'
            ? 'ring-pulse'
            : result.verdict === 'GO'
              ? 'calm-in'
              : undefined
        }
      >
        <div className="flex flex-wrap items-center gap-4 pr-16">
          <VerdictBadge verdict={result.verdict} size="lg" pulse />
          <h2 className="text-[22px] leading-tight font-[520] tracking-[-0.03em] text-fg-1">
            {head.title}
          </h2>
        </div>
        <p className="mt-3 max-w-[60ch] text-fg-2">{head.body}</p>

        {result.reasons.length > 0 ? (
          <ul className="mt-6 flex flex-col gap-2">
            {result.reasons.map((r) => {
              const Icon = ICON[r.severity]
              return (
                <li
                  key={r.code}
                  className="flex items-start gap-3 rounded-2xl bg-sunken p-4"
                >
                  <span
                    className={cnm(
                      'mt-0.5 grid size-6 shrink-0 place-items-center rounded-full',
                      TONE[r.severity],
                    )}
                  >
                    <Icon className="size-3.5" strokeWidth={2.4} aria-hidden />
                  </span>
                  <div>
                    <p className="text-[15px] text-fg-1">{r.message}</p>
                    <p className="mt-0.5 font-mono text-[12px] text-fg-3">
                      {r.code}
                    </p>
                  </div>
                </li>
              )
            })}
          </ul>
        ) : null}
      </Card>

      {result.match ? (
        <Card icon="wallet">
          <h3 className="t-h3 mb-1 pr-16">The lookalike match</h3>
          <p className="mb-5 text-[15px] text-fg-2">
            {result.match.tier === 'STRONG'
              ? 'First and last characters match'
              : 'The last characters match'}
            : {pre} leading, {suf} trailing. Highlighted characters are
            identical.
          </p>
          <div className="flex flex-col gap-2">
            <AddressRow
              label="An address you already paid"
              value={result.match.address}
              lit
              pre={pre}
              suf={suf}
            />
            <AddressRow
              label="The recipient you entered"
              value={destination}
              lit
              pre={pre}
              suf={suf}
              flagged={result.verdict === 'BLOCK'}
            />
          </div>
        </Card>
      ) : null}

      <div className="grid gap-4">
        <Signals
          signals={s}
          historySince={result.historySince}
          destination={destination}
        />
        <Registry destination={destination} />
      </div>

      {result.evidence.length > 0 ? (
        <Card icon="check">
          <h3 className="t-h3 mb-4 pr-16">Evidence</h3>
          <ul className="divide-y divide-line">
            {result.evidence.map((e) => (
              <li
                key={e.txHash}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-[14px]"
              >
                <span className="text-fg-2">
                  {e.variant.toLowerCase().replace('_', ' ')},{' '}
                  {e.tier === 'STRONG' ? 'first and last match' : 'last match'}
                  <span className="text-fg-3"> ({timeAgo(e.ts)})</span>
                </span>
                <span className="flex gap-4">
                  <ExternalLink href={publicTxUrl(e.realTxHash)}>
                    your payment
                  </ExternalLink>
                  <ExternalLink href={publicTxUrl(e.txHash)}>
                    the dust
                  </ExternalLink>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <p className="px-2 text-[13px] text-fg-3">
        {result.historySince
          ? `Matched against payment history Doppel has indexed since ${formatDate(result.historySince)}. Older payments are not known.`
          : 'Doppel has no indexed payment history to compare against yet.'}
      </p>
    </div>
  )
}

const ROW = {
  hidden: { opacity: 0, y: 4, filter: 'blur(4px)' },
  shown: {
    opacity: 1,
    y: 0,
    filter: 'blur(0px)',
    transition: { duration: 0.35, ease: ease.feed },
  },
}

function Row({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone?: 'go' | 'warn' | 'block'
}) {
  return (
    <motion.div
      variants={ROW}
      className="flex items-center justify-between gap-4 py-2.5 text-[14px]"
    >
      <dt className="text-fg-2">{label}</dt>
      <dd
        className={cnm(
          'text-right font-[480]',
          tone === 'go' && 'text-go',
          tone === 'warn' && 'text-warn',
          tone === 'block' && 'text-block',
          !tone && 'text-fg-1',
        )}
      >
        {value}
      </dd>
    </motion.div>
  )
}

function Signals({
  signals: s,
  destination,
}: {
  signals: CheckResponse['signals']
  historySince: string | null
  destination: string
}) {
  return (
    <Card icon="radar">
      <h3 className="t-h3 mb-2 pr-16">Signals</h3>
      <motion.dl
        initial="hidden"
        animate="shown"
        transition={{
          staggerChildren: stagger.item,
          delayChildren: stagger.itemStart,
        }}
        className="divide-y divide-line"
      >
        <Row
          label="In the Doppel threat feed"
          value={
            s.listed
              ? s.listedSource === 'registry'
                ? 'Confirmed poisoner, listed on chain'
                : 'Confirmed poisoner'
              : s.detected
                ? 'Detected, not confirmed'
                : 'No'
          }
          tone={s.listed ? 'block' : s.detected ? 'warn' : 'go'}
        />
        <Row
          label="Sent you dust"
          value={s.dustedSender ? 'Yes' : 'No'}
          tone={s.dustedSender ? 'block' : undefined}
        />
        <Row
          label="Account exists"
          value={
            s.destinationExists === null
              ? 'Unknown'
              : s.destinationExists
                ? 'Yes'
                : 'No, never funded'
          }
          tone={s.destinationExists === false ? 'warn' : undefined}
        />
        <Row
          label="Copied one of your memos"
          value={s.copiedMemos > 0 ? `${s.copiedMemos}` : 'No'}
          tone={s.copiedMemos > 0 ? 'warn' : undefined}
        />
        <Row
          label="Directory"
          value={
            s.directory
              ? (s.directory.name ?? s.directory.tags.join(', ')) || 'Tagged'
              : 'Not listed'
          }
        />
      </motion.dl>
      {s.registry?.checked === false ? (
        <p className="mt-3 text-[13px] text-warn">
          The on-chain registry could not be reached for this check, so the
          verdict used local data only. A GO is less certain.
        </p>
      ) : null}
      <p className="mt-3 text-[13px]">
        {s.detected || s.listed ? (
          <Link
            to="/radar/poisoner/$address"
            params={{ address: destination }}
            className="text-accent-text hover:underline"
          >
            Open this address on the radar
          </Link>
        ) : null}
      </p>
    </Card>
  )
}

function Registry({ destination }: { destination: string }) {
  const q = useIsListed(destination)
  return (
    <Card icon="registry">
      <h3 className="t-h3 mb-2 pr-16">On-chain registry</h3>
      <p className="mb-3 text-[14px] text-fg-2">
        A free is_listed simulation against the Soroban contract on testnet.
      </p>
      {q.isPending ? (
        <Skeleton className="h-9 w-40" />
      ) : q.isError ? (
        <p className="flex items-center gap-2 text-[14px] text-warn">
          <CircleAlert className="size-4" aria-hidden /> Could not reach Stellar
          testnet RPC.
        </p>
      ) : (
        <p
          className={cnm(
            'inline-flex h-8 items-center rounded-full px-3.5 text-[14px] font-[550]',
            q.data.listed ? 'bg-block-bg text-block' : 'bg-go-bg text-go',
          )}
        >
          {q.data.listed ? 'Listed as a poisoner' : 'Not listed'}
        </p>
      )}
      {q.data?.listed ? (
        <div className="mt-4">
          <ThreatFacts address={destination} />
        </div>
      ) : null}
      <p className="mt-4 text-[13px] text-fg-3">
        Registry{' '}
        <ExternalLink
          href={contractUrl(deployments.registry.id)}
        >{`${deployments.registry.id.slice(0, 6)}\u2026${deployments.registry.id.slice(-4)}`}</ExternalLink>
      </p>
    </Card>
  )
}
