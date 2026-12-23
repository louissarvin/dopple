import { useMemo, useState } from 'react'
import type { PoisonEvent } from '@/lib/schemas'
import { Chip } from '@/components/radar/bits'
import Address from '@/components/ui/Address'
import { Button } from '@/components/ui/Button'
import ExternalLink from '@/components/ui/ExternalLink'
import { groupEvents } from '@/lib/groupEvents'
import { shortAddress } from '@/utils/address'
import { publicTxUrl } from '@/utils/explorer'
import { formatInt, timeAgo } from '@/utils/time'

const VARIANT: Record<string, string> = {
  LOOKALIKE: 'Lookalike',
  MEMO_COPY: 'Memo copy',
  MUXED: 'Muxed',
}
const SHOWN = 5

/** Events grouped by target and twin, each showing the poisoner next to the address it copies. */
export default function PoisonerEvents({
  address,
  events,
}: {
  address: string
  events: ReadonlyArray<PoisonEvent>
}) {
  const groups = useMemo(() => groupEvents(events), [events])
  const [all, setAll] = useState(false)
  const rows = all ? groups : groups.slice(0, SHOWN)
  return (
    <>
      <ul className="divide-y divide-line">
        {rows.map((g) => (
          <li key={g.key} className="flex flex-col gap-3 py-5">
            <div className="flex flex-wrap items-center gap-2">
              <Chip tone="block">
                {formatInt(g.count)} {g.count === 1 ? 'event' : 'events'}
              </Chip>
              {g.variants.map((v) => (
                <Chip key={v}>{VARIANT[v] ?? v}</Chip>
              ))}
              <span className="text-[13px] text-fg-3">
                {g.count === 1
                  ? timeAgo(g.last)
                  : `${timeAgo(g.first)} to ${timeAgo(g.last)}`}
              </span>
            </div>
            <div className="grid gap-2 text-[13px] sm:text-[14px]">
              <div className="rounded-2xl bg-block-bg p-3 ring-1 ring-block/40">
                <p className="mb-1 text-[12px] text-fg-3">This address</p>
                <Address value={address} pre={g.pre} suf={g.suf} lit />
              </div>
              <div className="rounded-2xl bg-surface p-3 ring-1 ring-line">
                <p className="mb-1 text-[12px] text-fg-3">Looks the same as</p>
                <Address value={g.imitates} pre={g.pre} suf={g.suf} lit />
              </div>
            </div>
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-fg-3">
              <span>
                target{' '}
                <span className="font-mono">{shortAddress(g.target)}</span>
              </span>
              <ExternalLink href={publicTxUrl(g.txHash)}>
                latest tx
              </ExternalLink>
            </p>
          </li>
        ))}
      </ul>
      {groups.length > SHOWN ? (
        <div className="pt-3">
          <Button variant="soft" size="sm" onClick={() => setAll((v) => !v)}>
            {all ? 'Show fewer' : `Show all ${groups.length} targets`}
          </Button>
        </div>
      ) : null}
    </>
  )
}
