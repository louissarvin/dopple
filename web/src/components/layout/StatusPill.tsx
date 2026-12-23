import { useHealth } from '@/hooks/useDoppelData'
import { cnm } from '@/utils/style'

/** Live backend status from /healthz. Honest about degraded and unreachable. */
export default function StatusPill({ className }: { className?: string }) {
  const { data, isPending, isError } = useHealth()
  const state = isPending
    ? 'checking'
    : isError
      ? 'down'
      : data.status === 'ok'
        ? 'ok'
        : 'degraded'
  const label = {
    checking: 'Checking status',
    down: 'Feed unreachable',
    ok: 'Operational',
    degraded: 'Degraded',
  }[state]
  const dot = {
    checking: 'bg-fg-4',
    down: 'bg-block',
    ok: 'bg-go',
    degraded: 'bg-warn',
  }[state]
  return (
    <span
      role="status"
      className={cnm(
        'inline-flex h-8 items-center gap-2 rounded-full bg-sunken px-3 text-[14px] text-fg-2 ring-1 ring-line',
        className,
      )}
    >
      <span className="relative grid size-2 place-items-center">
        {state === 'ok' ? (
          <span
            aria-hidden
            className={cnm('absolute size-2 rounded-full', dot)}
            style={{ animation: 'ping 1.6s cubic-bezier(0,0,.2,1) infinite' }}
          />
        ) : null}
        <span
          aria-hidden
          className={cnm('relative size-2 rounded-full', dot)}
        />
      </span>
      {label}
    </span>
  )
}
