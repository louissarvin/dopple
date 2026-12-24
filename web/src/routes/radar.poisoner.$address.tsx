import { Link, createFileRoute } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import PageShell from '@/components/layout/PageShell'
import { Chip, Feed, LossList } from '@/components/radar/bits'
import Card from '@/components/ui/Card'
import PoisonerEvents from '@/components/data/PoisonerEvents'
import ThreatFacts from '@/components/data/ThreatFacts'
import Address from '@/components/ui/Address'
import CopyButton from '@/components/ui/CopyButton'
import ExternalLink from '@/components/ui/ExternalLink'
import { buttonClass } from '@/components/ui/Button'
import { usePoisoner } from '@/hooks/useDoppelData'
import { contractUrl, txUrl } from '@/lib/deployments'
import { shortAddress } from '@/utils/address'
import { formatDate, formatInt, timeAgo } from '@/utils/time'

export const Route = createFileRoute('/radar/poisoner/$address')({
  head: () => ({ meta: [{ title: 'Poisoner | Doppel' }] }),
  component: PoisonerPage,
})

const STATUS = {
  listed: { label: 'Listed on the registry', tone: 'block' },
  held: { label: 'Held for review', tone: 'warn' },
  pending: { label: 'Vetted, pending listing', tone: 'warn' },
  vetting: { label: 'Being vetted', tone: 'neutral' },
  suppressed: { label: 'Suppressed (found wrong)', tone: 'go' },
} as const

function PoisonerPage() {
  const { address } = Route.useParams()
  const q = usePoisoner(address)
  const p = q.data

  return (
    <PageShell
      eyebrow="Poisoner"
      title="One address, everything it did."
      lead="Where it was funded, who it imitated and what reached the registry."
      actions={
        <Link
          to="/radar"
          className="inline-flex items-center gap-1.5 text-[14px] text-fg-2 hover:text-fg-1"
        >
          <ArrowLeft className="size-4" aria-hidden /> Back to the radar
        </Link>
      }
    >
      <Feed q={q} count={p ? 1 : 0} empty="This address is not in the feed.">
        {p ? (
          <div className="flex flex-col gap-4">
            <Card icon="poisoner">
              <div className="flex flex-wrap items-center gap-2">
                <Chip tone={STATUS[p.registry.status].tone}>
                  {STATUS[p.registry.status].label}
                </Chip>
                {p.directory?.tags.map((t) => (
                  <Chip key={t}>{t}</Chip>
                ))}
              </div>
              <div className="mt-4 flex items-start gap-2">
                <Address
                  value={p.address}
                  className="text-[15px] leading-[1.6]"
                />
                <CopyButton
                  value={p.address}
                  label="Copy address"
                  className="shrink-0"
                />
              </div>
              <dl className="mt-6 grid gap-x-8 gap-y-4 text-[14px] sm:grid-cols-2 lg:grid-cols-4">
                <Fact label="Hits" value={formatInt(p.hits)} />
                <Fact label="First seen" value={formatDate(p.firstSeen)} />
                <Fact label="Last seen" value={timeAgo(p.lastSeen)} />
                <Fact
                  label="Campaign"
                  value={
                    p.campaignId ? (
                      <Link
                        to="/radar/campaign/$id"
                        params={{ id: p.campaignId }}
                        className="font-mono text-accent-text hover:underline"
                      >
                        {shortAddress(p.campaignId)}
                      </Link>
                    ) : (
                      'None'
                    )
                  }
                />
                {p.funder ? (
                  <Fact
                    label="Funded by"
                    value={
                      <span className="font-mono">
                        {shortAddress(p.funder)}
                      </span>
                    }
                  />
                ) : null}
                {p.mergedInto ? (
                  <Fact
                    label="Merged into"
                    value={
                      <span className="font-mono">
                        {shortAddress(p.mergedInto)}
                      </span>
                    }
                  />
                ) : null}
              </dl>
              <div className="mt-6 flex flex-wrap gap-3">
                <Link
                  to="/check"
                  search={{ destination: p.address }}
                  className={buttonClass('solid', 'sm')}
                >
                  Check against a wallet
                </Link>
                <ExternalLink href={p.explorer}>Stellar Expert</ExternalLink>
              </div>
            </Card>

            <Card icon="registry">
              <h2 className="t-h3 mb-1">Registry</h2>
              <p className="mb-4 text-[13px] text-fg-3">
                Read from testnet just now.
              </p>
              <ThreatFacts address={p.address} />
              <dl className="mt-4 grid gap-x-8 gap-y-3 border-t border-line pt-4 text-[14px] sm:grid-cols-2">
                <Fact
                  label="Contract"
                  value={
                    <ExternalLink href={contractUrl(p.registry.contract)}>
                      {shortAddress(p.registry.contract, 5)}
                    </ExternalLink>
                  }
                />
                {p.registry.txHash ? (
                  <Fact
                    label="Report transaction"
                    value={
                      <ExternalLink href={txUrl(p.registry.txHash)}>
                        {shortAddress(p.registry.txHash, 6)}
                      </ExternalLink>
                    }
                  />
                ) : null}
                {p.registry.holdReason ? (
                  <Fact label="Hold reason" value={p.registry.holdReason} />
                ) : null}
              </dl>
            </Card>

            <Card icon="dust">
              <h2 className="t-h3 mb-1">Recent events</h2>
              <p className="text-[13px] text-fg-3">
                Grouped by target from the latest {p.events.length} of{' '}
                {formatInt(p.hits)}.
              </p>
              {p.events.length === 0 ? (
                <p className="py-4 text-[15px] text-fg-3">
                  No events recorded.
                </p>
              ) : (
                <PoisonerEvents address={p.address} events={p.events} />
              )}
            </Card>

            <Card icon="dust">
              <h2 className="t-h3 mb-4">Losses linked to it</h2>
              <LossList losses={p.losses} />
            </Card>
          </div>
        ) : null}
      </Feed>
    </PageShell>
  )
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-fg-3">{label}</dt>
      <dd className="mt-0.5 text-fg-1">{value}</dd>
    </div>
  )
}
