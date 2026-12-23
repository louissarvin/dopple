import { Link } from '@tanstack/react-router'
import type { ComponentProps, ReactNode } from 'react'
import { cnm } from '@/utils/style'

type Variant = 'solid' | 'soft' | 'ghost'
type Size = 'sm' | 'lg'

const base =
  'inline-flex shrink-0 select-none items-center justify-center gap-2 rounded-full font-[450] tracking-[-0.01em] whitespace-nowrap ' +
  'transition-[transform,background-color,color,opacity] duration-(--dur-fast) ease-out active:scale-[0.99] disabled:pointer-events-none disabled:opacity-60 ' +
  'aria-disabled:pointer-events-none aria-disabled:opacity-60'

const variants: Record<Variant, string> = {
  solid:
    'bg-accent text-accent-fg [@media(hover:hover)]:hover:bg-[color-mix(in_srgb,var(--accent)_86%,black)]',
  soft: 'bg-accent-soft text-accent-text [@media(hover:hover)]:hover:bg-[color-mix(in_srgb,var(--accent-text)_18%,transparent)]',
  ghost:
    'text-fg-2 [@media(hover:hover)]:hover:bg-sunken [@media(hover:hover)]:hover:text-fg-1',
}

const sizes: Record<Size, string> = {
  sm: 'h-8 px-4 text-[14px]',
  lg: 'h-12 px-6 text-[17px]',
}

interface Shared {
  variant?: Variant
  size?: Size
  className?: string
  children: ReactNode
}

type ButtonProps = Shared & Omit<ComponentProps<'button'>, keyof Shared>
type LinkProps = Shared & Omit<ComponentProps<typeof Link>, keyof Shared>
type AnchorProps = Shared & Omit<ComponentProps<'a'>, keyof Shared>

/** Class string for anything that must look like a button, e.g. a typed Link with search params. */
export const buttonClass = (
  variant: Variant = 'solid',
  size: Size = 'lg',
  className?: string,
) => cnm(base, variants[variant], sizes[size], className)

export function Button({
  variant = 'solid',
  size = 'lg',
  className,
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      className={cnm(base, variants[variant], sizes[size], className)}
      {...rest}
    />
  )
}

export function ButtonLink({
  variant = 'solid',
  size = 'lg',
  className,
  ...rest
}: LinkProps) {
  return (
    <Link
      className={cnm(base, variants[variant], sizes[size], className)}
      {...rest}
    />
  )
}

/** External anchor. Always opens safely in a new tab. */
export function ButtonAnchor({
  variant = 'solid',
  size = 'lg',
  className,
  ...rest
}: AnchorProps) {
  return (
    <a
      target="_blank"
      rel="noopener noreferrer"
      className={cnm(base, variants[variant], sizes[size], className)}
      {...rest}
    />
  )
}
