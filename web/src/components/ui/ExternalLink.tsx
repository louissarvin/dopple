import { ArrowUpRight } from 'lucide-react'
import type { ComponentProps } from 'react'
import { cnm } from '@/utils/style'

const SAFE = /^https:\/\//

/** External link. Rejects anything that is not https so a poisoned URL never reaches an href. */
export default function ExternalLink({
  href,
  className,
  children,
  ...rest
}: ComponentProps<'a'>) {
  if (!href || !SAFE.test(href))
    return <span className={className}>{children}</span>
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cnm(
        'inline-flex items-center gap-1 text-accent-text underline-offset-4 [@media(hover:hover)]:hover:underline',
        className,
      )}
      {...rest}
    >
      {children}
      <ArrowUpRight
        className="size-3.5 transition-transform duration-(--dur-base) [a:hover_&]:translate-x-px [a:hover_&]:-translate-y-px"
        aria-hidden
      />
    </a>
  )
}
