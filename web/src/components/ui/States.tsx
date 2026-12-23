import { RefreshCw, ServerCrash } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { cnm } from '@/utils/style'

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cnm('skeleton', className)} />
}

interface MessageProps {
  title: string
  body?: string
  action?: ReactNode
  className?: string
  icon?: ReactNode
}

export function EmptyState({
  title,
  body,
  action,
  className,
  icon,
}: MessageProps) {
  return (
    <div
      className={cnm(
        'group flex flex-col items-center gap-3 px-6 py-12 text-center',
        className,
      )}
    >
      {icon}
      <p className="text-[17px] font-[500] tracking-[-0.02em] text-fg-1">
        {title}
      </p>
      {body ? (
        <p className="max-w-[44ch] text-[15px] text-fg-3">{body}</p>
      ) : null}
      {action}
    </div>
  )
}

/** Honest failure state. Names what failed and offers a retry, never fake data. */
export function ErrorState({
  title = 'The Doppel feed is not reachable',
  message,
  onRetry,
  retrying,
  className,
}: {
  title?: string
  message?: string
  onRetry?: () => void
  retrying?: boolean
  className?: string
}) {
  return (
    <div
      role="alert"
      className={cnm(
        'flex flex-col items-center gap-3 px-6 py-12 text-center',
        className,
      )}
    >
      <span className="grid size-11 place-items-center rounded-full bg-block-bg text-block">
        <ServerCrash className="size-5" aria-hidden />
      </span>
      <p className="text-[17px] font-[500] tracking-[-0.02em] text-fg-1">
        {title}
      </p>
      {message ? (
        <p className="max-w-[48ch] text-[15px] text-fg-3">{message}</p>
      ) : null}
      {onRetry ? (
        <Button variant="soft" size="sm" onClick={onRetry} disabled={retrying}>
          <RefreshCw
            className={cnm('size-3.5', retrying && 'animate-spin')}
            aria-hidden
          />
          Try again
        </Button>
      ) : null}
    </div>
  )
}
