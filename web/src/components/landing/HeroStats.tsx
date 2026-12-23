import RollNumber from '@/components/ui/RollNumber'
import { StatValue } from '@/components/ui/Stat'
import { useStats } from '@/hooks/useDoppelData'
import { timeAgo } from '@/utils/time'

/** Glass counters over the hero art, straight from /v1/stats. */
export default function HeroStats() {
  const { data, isPending, isError } = useStats()
  const items = [
    {
      label: 'Events indexed',
      value: data ? <RollNumber value={data.events.total} /> : '',
    },
    {
      label: 'Poisoners tracked',
      value: data ? <RollNumber value={data.poisoners.total} /> : '',
    },
    {
      label: 'Listed on chain',
      hint: 'Read from testnet',
      value: data?.registry.onChain ? (
        <RollNumber value={data.registry.onChain.listed} />
      ) : (
        ''
      ),
    },
  ]
  return (
    <div>
      <dl className="grid gap-px overflow-hidden rounded-[24px] bg-line ring-1 ring-line backdrop-blur-xl grid-cols-3 [&>div]:bg-[rgb(36_16_61/0.55)]">
        {items.map((s) => (
          <div
            key={s.label}
            className="flex flex-col gap-1 px-3 py-4 md:px-6 md:py-5"
          >
            <dd className="order-1 text-[20px] leading-[1.15] md:text-[32px] font-[550] tracking-[-0.04em] text-fg-1 tabular">
              <StatValue pending={isPending} error={isError}>
                {s.value}
              </StatValue>
            </dd>
            <dt className="order-2 text-[11px] leading-tight text-fg-3 md:text-[14px]">
              {s.label}
              {'hint' in s ? (
                <span className="block text-[10px] text-fg-4 md:text-[12px]">
                  {s.hint}
                </span>
              ) : null}
            </dt>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-[13px] text-fg-3">
        {isError
          ? 'The live feed is offline right now, so no numbers are shown.'
          : data?.latestEventAt
            ? `Last lookalike seen ${timeAgo(data.latestEventAt)}. Counts come from the Doppel indexer, refreshed every minute.`
            : 'Counts come from the Doppel indexer, refreshed every minute.'}
      </p>
    </div>
  )
}
