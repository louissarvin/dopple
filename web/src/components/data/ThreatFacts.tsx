import { useThreat } from '@/hooks/useDoppelData'
import { formatDate, formatInt } from '@/utils/time'

const Row = ({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) => (
  <div>
    <dt className="text-fg-3">{label}</dt>
    <dd className="mt-0.5 text-fg-1">{children}</dd>
  </div>
)

/** Registry `threat(addr)` read live from testnet: expiry, first and last seen, variant. */
export default function ThreatFacts({ address }: { address: string }) {
  const q = useThreat(address)
  if (q.isPending)
    return <p className="text-[14px] text-fg-3">Reading the registry entry</p>
  if (q.isError)
    return (
      <p className="text-[14px] text-warn">
        Could not read the registry entry from testnet right now.
      </p>
    )
  const t = q.data.threat
  if (!t)
    return (
      <p className="text-[14px] text-fg-3">
        No live listing at ledger {formatInt(q.data.ledger)}.
      </p>
    )
  return (
    <dl className="grid gap-x-8 gap-y-3 text-[14px] sm:grid-cols-2">
      <Row label="Listed until">
        ledger {formatInt(t.expiresLedger)}, about {formatDate(t.expiresAt)}
      </Row>
      <Row label="First seen">
        ledger {formatInt(t.firstSeenLedger)}, about {formatDate(t.firstSeenAt)}
      </Row>
      <Row label="Last seen">
        ledger {formatInt(t.lastSeenLedger)}, about {formatDate(t.lastSeenAt)}
      </Row>
      <Row label="Variant">
        {t.variantLabels.length
          ? t.variantLabels.join(', ')
          : `Unlabeled (${t.variant})`}
      </Row>
    </dl>
  )
}
