import Card from '@/components/ui/Card'
import ExternalLink from '@/components/ui/ExternalLink'
import { useReports } from '@/hooks/useDoppelData'
import { txUrl } from '@/lib/deployments'
import { shortAddress } from '@/utils/address'
import { formatInt, timeAgo } from '@/utils/time'

/** Registry `reported` events read from Stellar RPC: what the attestor listed on chain lately. */
export default function ReportsFeed() {
  const q = useReports()
  return (
    <Card icon="registry">
      <h2 className="t-h3 mb-1">On chain now</h2>
      <p className="mb-3 text-[14px] text-fg-3">
        Report transactions the attestor sent to the testnet registry, read from
        Stellar RPC events.
        {q.data
          ? ` Last ${formatInt(q.data.windowLedgers)} ledgers, about ${Math.round((q.data.windowLedgers * 5) / 3600)} hours.`
          : ''}
      </p>
      {q.isPending ? (
        <p className="py-4 text-[15px] text-fg-3">
          Reading events from testnet
        </p>
      ) : q.isError ? (
        <p className="py-4 text-[15px] text-warn">
          Stellar RPC is not reachable right now, so the on-chain feed is
          unavailable.
        </p>
      ) : q.data.reports.length === 0 ? (
        <p className="py-4 text-[15px] text-fg-3">
          No reports in this window. RPC keeps about seven days of events.
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {q.data.reports.map((r) => (
            <li
              key={r.txHash}
              className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-3 text-[14px]"
            >
              <span className="text-fg-1">
                Listed {r.addresses}{' '}
                {r.addresses === 1 ? 'address' : 'addresses'}
                <span className="text-fg-3">
                  {' '}
                  {r.variantLabels.length
                    ? r.variantLabels.join(', ')
                    : `variant ${r.variant}`}
                </span>
              </span>
              <span className="flex items-baseline gap-3 text-fg-3">
                <span>ledger {formatInt(r.ledger)}</span>
                <span>{timeAgo(r.closedAt)}</span>
                <ExternalLink href={txUrl(r.txHash)}>
                  {shortAddress(r.txHash, 6)}
                </ExternalLink>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
