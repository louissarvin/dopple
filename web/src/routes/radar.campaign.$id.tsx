import { Link, createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import PageShell from '@/components/layout/PageShell'
import { EventRow, Feed, LossList } from '@/components/radar/bits'
import Card from '@/components/ui/Card'
import Address from '@/components/ui/Address'
import { Button } from '@/components/ui/Button'
import ExternalLink from '@/components/ui/ExternalLink'
import { useCampaign } from '@/hooks/useDoppelData'
import { shortAddress } from '@/utils/address'
import { formatDate, formatInt, timeAgo } from '@/utils/time'

export const Route = createFileRoute('/radar/campaign/$id')({
  head: () => ({ meta: [{ title: 'Campaign | Doppel' }] }),
  component: CampaignPage,
})

function CampaignPage() {
  const { id } = Route.useParams()
  const q = useCampaign(id)
  const c = q.data
  const [all, setAll] = useState(false)

  return (
    <PageShell
      eyebrow="Campaign"
      title="Poisoners that share a funder."
      lead="Lookalike addresses are cheap, so they are grouped by the account that pays for them."
      actions={
        <Link
          to="/radar"
          search={{ tab: 'campaigns' }}
          className="inline-flex items-center gap-1.5 text-[14px] text-fg-2 hover:text-fg-1"
        >
          <ArrowLeft className="size-4" aria-hidden /> Back to campaigns
        </Link>
      }
    >
      <Feed q={q} count={c ? 1 : 0} empty="This campaign is not in the feed.">
        {c ? (
          <div className="flex flex-col gap-4">
            <Card icon="campaign">
              <p className="text-[13px] text-fg-3">Funder</p>
              <Address
                value={c.id}
                className="mt-1 block text-[15px] leading-[1.6]"
              />
              <dl className="mt-6 grid gap-x-8 gap-y-4 text-[14px] sm:grid-cols-2 lg:grid-cols-4">
                <Fact label="Poisoners" value={formatInt(c.poisoners.length)} />
                <Fact label="Wallets targeted" value={formatInt(c.targets)} />
                <Fact
                  label="Losses"
                  value={`${formatInt(c.losses.length)} (${Number(c.lossXlm).toLocaleString('en-US', { maximumFractionDigits: 2 })} XLM)`}
                />
                <Fact label="First seen" value={formatDate(c.firstSeen)} />
                <Fact label="Last seen" value={timeAgo(c.lastSeen)} />
                {c.directory ? (
                  <Fact
                    label="Directory"
                    value={c.directory.name ?? c.directory.tags.join(', ')}
                  />
                ) : null}
              </dl>
              <div className="mt-6">
                <ExternalLink href={c.explorer}>Stellar Expert</ExternalLink>
              </div>
            </Card>

            <Card icon="poisoner">
              <h2 className="t-h3 mb-1">Poisoner addresses</h2>
              <ul className="divide-y divide-line">
                {(all ? c.poisoners : c.poisoners.slice(0, 20)).map((p) => (
                  <li key={p.address} className="flex flex-col gap-1.5 py-4">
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
                    <p className="text-[13px] text-fg-3">
                      {formatInt(p.hits)} hits, last seen {timeAgo(p.lastSeen)}
                      {p.mergedInto
                        ? `, merged into ${shortAddress(p.mergedInto)}`
                        : ''}
                    </p>
                  </li>
                ))}
              </ul>
              {!all && c.poisoners.length > 20 ? (
                <div className="flex justify-center pt-4">
                  <Button variant="soft" onClick={() => setAll(true)}>
                    Show all {formatInt(c.poisoners.length)}
                  </Button>
                </div>
              ) : null}
            </Card>

            {c.children.length > 0 ? (
              <Card icon="campaign">
                <h2 className="t-h3 mb-1">Linked campaigns</h2>
                <ul className="divide-y divide-line">
                  {c.children.map((k) => (
                    <li
                      key={k.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-3 text-[14px]"
                    >
                      <Link
                        to="/radar/campaign/$id"
                        params={{ id: k.id }}
                        className="font-mono text-accent-text hover:underline"
                      >
                        {shortAddress(k.id)}
                      </Link>
                      <span className="text-fg-3">
                        {formatInt(k.poisoners)} poisoners,{' '}
                        {formatInt(k.events)} events
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}

            <Card icon="dust">
              <h2 className="t-h3 mb-1">Recent events</h2>
              <ul className="divide-y divide-line">
                {c.events.map((e) => (
                  <EventRow key={e.id} e={e} />
                ))}
              </ul>
            </Card>

            <Card icon="dust">
              <h2 className="t-h3 mb-4">Losses</h2>
              <LossList losses={c.losses} />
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
