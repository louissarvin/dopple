import { Link, useRouterState } from '@tanstack/react-router'
import { AnimatePresence, animate, motion, useMotionValue } from 'motion/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { IconName } from '@/components/ui/Icon'
import type { ReactNode } from 'react'
import { usePrefersReducedMotion } from '@/components/fx/useInViewport'
import Icon from '@/components/ui/Icon'
import { dur, spring, stagger } from '@/config/motion'
import Wordmark from '@/components/brand/Wordmark'
import { buttonClass } from '@/components/ui/Button'
import { cnm } from '@/utils/style'

type Key =
  | 'guard'
  | 'policy'
  | 'registry'
  | 'devkit'
  | 'cli'
  | 'agent'
  | 'radar'
  | 'campaigns'
  | 'check'

interface Item {
  key: Key
  title: string
  desc: string
  icon: IconName
}

interface Menu {
  label: string
  items: Array<Item>
}

const MENUS: Array<Menu> = [
  {
    label: 'Product',
    items: [
      {
        key: 'guard',
        title: 'Wallet guard',
        desc: 'Blocks lookalikes before you sign',
        icon: 'wallet',
      },
      {
        key: 'policy',
        title: 'On-chain policy',
        desc: 'Smart account policy, block only',
        icon: 'policy',
      },
      {
        key: 'registry',
        title: 'Threat registry',
        desc: 'Known poisoners, readable on chain',
        icon: 'registry',
      },
    ],
  },
  {
    label: 'Developers',
    items: [
      {
        key: 'devkit',
        title: 'Stellar Wallets Kit',
        desc: 'Wrap any module with withDoppel',
        icon: 'protect',
      },
      {
        key: 'cli',
        title: 'Stellar CLI plugin',
        desc: 'The exit code is the verdict',
        icon: 'cli',
      },
      {
        key: 'agent',
        title: 'Agent wallet',
        desc: 'Live testnet run, x402 and MCP',
        icon: 'agent',
      },
    ],
  },
  {
    label: 'Live',
    items: [
      {
        key: 'radar',
        title: 'Radar feed',
        desc: 'Every lookalike as it lands',
        icon: 'radar',
      },
      {
        key: 'campaigns',
        title: 'Campaigns',
        desc: 'Poisoners grouped by funder',
        icon: 'campaign',
      },
      {
        key: 'check',
        title: 'Check an address',
        desc: 'Paste a recipient, get a verdict',
        icon: 'check',
      },
    ],
  },
]

/** One place that maps a menu key to a typed route. */
function ItemLink({
  k,
  className,
  children,
  onClick,
  onKeyDown,
}: {
  k: Key
  className?: string
  children: ReactNode
  onClick?: () => void
  onKeyDown?: (e: React.KeyboardEvent) => void
}) {
  const common = { className, onClick, onKeyDown, children }
  switch (k) {
    case 'guard':
      return <Link to="/protect" {...common} />
    case 'policy':
      return <Link to="/protect" hash="policy" {...common} />
    case 'registry':
    case 'radar':
      return <Link to="/radar" {...common} />
    case 'campaigns':
      return <Link to="/radar" search={{ tab: 'campaigns' }} {...common} />
    case 'check':
      return <Link to="/check" {...common} />
    case 'agent':
      return <Link to="/agents" {...common} />
    case 'devkit':
    case 'cli':
      return <Link to="/" hash="developers" {...common} />
  }
}

const SHEET_LIST = {
  hidden: {},
  show: { transition: { delayChildren: 0.12, staggerChildren: stagger.sheet } },
} as const

const SHEET_ITEM_FLAT = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { duration: dur.fast } },
} as const

const SHEET_ITEM = {
  hidden: { opacity: 0, y: 8 },
  show: {
    opacity: 1,
    y: 0,
    transition: { duration: dur.base, ease: 'easeOut' },
  },
} as const

function usePanelTone() {
  const [tone, setTone] = useState<'light' | 'dark'>('light')
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    let raf = 0
    const read = () => {
      raf = 0
      setScrolled(window.scrollY > 0)
      // Tone comes from whichever surface fills most of the 64px band under the header.
      let next: 'light' | 'dark' =
        document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
      let best = 31
      for (const el of document.querySelectorAll<HTMLElement>('.panel')) {
        const r = el.getBoundingClientRect()
        const overlap = Math.min(r.bottom, 64) - Math.max(r.top, 0)
        if (overlap > best) {
          best = overlap
          next =
            el.closest<HTMLElement>('[data-tone]')?.dataset.tone === 'dark'
              ? 'dark'
              : 'light'
        }
      }
      setTone(next)
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(read)
    }
    read()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    const mo = new MutationObserver(onScroll)
    mo.observe(document.body, { childList: true, subtree: true })
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      mo.disconnect()
    }
  }, [])
  return { tone, scrolled }
}

export default function Header() {
  const { tone, scrolled } = usePanelTone()
  const reduced = usePrefersReducedMotion()
  const href = useRouterState({ select: (s) => s.location.href })
  const navigating = useRouterState({ select: (s) => s.isLoading })
  const [open, setOpen] = useState<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [mobile, setMobile] = useState(false)
  const dir = useRef(1)
  const headerRef = useRef<HTMLElement>(null)
  const mouse = useRef(false)
  const lastOpen = useRef<number | null>(null)
  const triggers = useRef<Array<HTMLButtonElement | null>>([])
  const innerRef = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(0)
  const glass = useMotionValue(0)

  const menuOpen = open !== null || mobile
  useEffect(() => {
    const controls = animate(glass, scrolled || menuOpen ? 1 : 0, spring.glass)
    return () => controls.stop()
  }, [scrolled, menuOpen, glass])

  useEffect(() => {
    const el = innerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setHeight(el.offsetHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [open])

  useEffect(() => {
    setOpen(null)
    setMobile(false)
  }, [href])

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 980px)')
    const on = () => mq.matches && setMobile(false)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])

  const show = useCallback((i: number | null) => {
    setOpen((cur) => {
      if (i !== null && cur !== null && cur !== i)
        dir.current = Math.sign(i - cur)
      if (i !== null && cur === null) dir.current = 1
      if (i !== null) lastOpen.current = i
      return i
    })
  }, [])

  // Close the mega menu on scroll and whenever the pointer is outside the header and panel.
  useEffect(() => {
    if (open === null) return
    const close = () => show(null)
    const onMove = (e: PointerEvent) => {
      const r = headerRef.current?.getBoundingClientRect()
      if (r && (e.clientY > r.bottom || e.clientY < r.top)) close()
    }
    const onDown = (e: PointerEvent) => {
      if (!headerRef.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, { passive: true })
    window.addEventListener('pointermove', onMove, { passive: true })
    window.addEventListener('pointerdown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerdown', onDown)
    }
  }, [open, show])

  const onEscape = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && open !== null) {
      const i = open
      show(null)
      triggers.current[i]?.focus()
    }
  }

  const cardKeys =
    (cardIndex: number, count: number, menuIndex: number) =>
    (e: React.KeyboardEvent) => {
      if (e.key !== 'Tab') return
      if (!e.shiftKey && cardIndex === count - 1) {
        e.preventDefault()
        const next = triggers.current[menuIndex + 1]
        show(null)
        if (next) next.focus()
        else document.getElementById('header-cta')?.focus()
      }
      if (e.shiftKey && cardIndex === 0) {
        e.preventDefault()
        triggers.current[menuIndex]?.focus()
      }
    }

  const current = open ?? lastOpen.current ?? 0
  const menu = MENUS[current]

  return (
    <motion.header
      ref={headerRef}
      data-tone={tone}
      data-nav={navigating ? '' : undefined}
      onKeyDown={onEscape}
      onPointerLeave={() => {
        setHover(null)
        show(null)
      }}
      style={{ ['--glass' as string]: glass }}
      className="hdr fixed inset-x-0 top-0 z-50 text-fg-1"
    >
      <div className="hdr-row mx-auto flex max-w-[1082px] items-center px-6 min-[980px]:px-12">
        <Link
          to="/"
          aria-label="Doppel home"
          className="relative rounded-full before:absolute before:-inset-x-2 before:-inset-y-3 before:content-['']"
        >
          <Wordmark animate />
        </Link>

        <nav
          aria-label="Primary"
          className="ms-auto hidden items-center gap-2 min-[980px]:flex"
        >
          {MENUS.map((m, i) => {
            const active = hover === i || open === i
            return (
              <button
                key={m.label}
                ref={(el) => {
                  triggers.current[i] = el
                }}
                type="button"
                aria-expanded={open === i}
                aria-controls="mega"
                onPointerEnter={(e) => {
                  setHover(i)
                  if (e.pointerType === 'mouse') show(i)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Tab' && !e.shiftKey && open === i) {
                    const first = document.querySelector<HTMLElement>(
                      `#mega ul[data-menu="${i}"] a`,
                    )
                    if (first) {
                      e.preventDefault()
                      first.focus()
                    }
                  }
                }}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                onClick={(e) =>
                  show(
                    e.detail > 0 && mouse.current ? i : open === i ? null : i,
                  )
                }
                onPointerDown={(e) => {
                  mouse.current = e.pointerType === 'mouse'
                }}
                className={cnm(
                  'relative flex h-8 items-center rounded-full px-4 text-[14px] font-[450] transition-colors duration-(--dur-base)',
                  active ? 'text-fg-1' : 'text-fg-2',
                )}
              >
                {active ? (
                  <motion.span
                    layoutId="nav-pill"
                    transition={spring.ui}
                    className="absolute inset-0 rounded-full bg-[color-mix(in_srgb,var(--fg-1)_6%,transparent)]"
                  />
                ) : null}
                <span className="relative">{m.label}</span>
              </button>
            )
          })}
          <Link
            id="header-cta"
            to="/check"
            className={buttonClass('solid', 'sm', 'ms-2')}
          >
            Check an address
          </Link>
        </nav>

        <button
          type="button"
          aria-label={mobile ? 'Close menu' : 'Open menu'}
          aria-expanded={mobile}
          aria-controls="mobile-nav"
          onClick={() => setMobile((v) => !v)}
          className="burger ms-auto grid size-10 place-content-center gap-[3.5px] rounded-full text-fg-1 ring-1 ring-line min-[980px]:hidden"
        >
          <i />
          <i />
        </button>
      </div>

      <motion.div
        id="mega"
        initial={false}
        animate={{
          height: open !== null ? height : 0,
          opacity: open !== null ? 1 : 0,
        }}
        transition={{
          ...spring.ui,
          opacity: { duration: 0.35, ease: 'easeOut' },
        }}
        className="hidden overflow-hidden min-[980px]:block"
        inert={open === null}
      >
        <div ref={innerRef} className="mx-auto max-w-[1082px] px-12 pb-5">
          <AnimatePresence
            mode="popLayout"
            initial={false}
            custom={dir.current}
          >
            <motion.ul
              key={current}
              data-menu={current}
              custom={dir.current}
              variants={{
                enter: (d: number) => ({ x: 16 * d, opacity: 0 }),
                center: { x: 0, opacity: 1 },
                exit: (d: number) => ({ x: -16 * d, opacity: 0 }),
              }}
              initial="enter"
              animate="center"
              exit="exit"
              transition={{ duration: dur.base }}
              className="grid grid-cols-[repeat(auto-fill,minmax(312px,1fr))] items-stretch gap-4"
            >
              {menu.items.map((it, ci) => (
                <li key={it.key} className="h-full">
                  <MenuCard
                    item={it}
                    onKeyDown={cardKeys(ci, menu.items.length, current)}
                    onClick={() => show(null)}
                  />
                </li>
              ))}
            </motion.ul>
          </AnimatePresence>
        </div>
      </motion.div>

      {mobile ? (
        <div
          id="mobile-nav"
          className="sheet-in max-h-[calc(100dvh-64px)] overflow-y-auto bg-[rgb(var(--hdr-bg)/0.94)] px-4 pt-2 pb-8 backdrop-blur-xl min-[980px]:hidden"
        >
          <motion.div variants={SHEET_LIST} initial="hidden" animate="show">
            {MENUS.map((m) => (
              <motion.section
                key={m.label}
                variants={reduced ? SHEET_ITEM_FLAT : SHEET_ITEM}
                className="mb-6"
              >
                <h2 className="mb-2 px-2 text-[13px] font-[450] text-accent-text">
                  {m.label}
                </h2>
                <ul className="grid gap-2">
                  {m.items.map((it) => (
                    <li key={it.key} className="h-full">
                      <MenuCard item={it} onClick={() => setMobile(false)} />
                    </li>
                  ))}
                </ul>
              </motion.section>
            ))}
            <motion.div variants={reduced ? SHEET_ITEM_FLAT : SHEET_ITEM}>
              <Link
                to="/check"
                className={buttonClass('solid', 'lg', 'w-full')}
                onClick={() => setMobile(false)}
              >
                Check an address
              </Link>
            </motion.div>
          </motion.div>
        </div>
      ) : null}
    </motion.header>
  )
}

function MenuCard({
  item,
  onClick,
  onKeyDown,
}: {
  item: Item
  onClick?: () => void
  onKeyDown?: (e: React.KeyboardEvent) => void
}) {
  return (
    <ItemLink
      k={item.key}
      onClick={onClick}
      onKeyDown={onKeyDown}
      className="group flex h-[74px] items-center gap-3 rounded-[24px] bg-surface p-4 shadow-[0_0_0_1px_color-mix(in_srgb,var(--fg-1)_5%,transparent)] transition-shadow duration-(--dur-fast) [@media(hover:hover)]:hover:shadow-[0_0_0_1px_color-mix(in_srgb,var(--fg-1)_8%,transparent),0_1px_2px_rgb(0_0_0/0.03)]"
    >
      <Icon name={item.icon} size={40} grey />
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] leading-[1.1] font-[450] tracking-[0.01em] text-fg-1">
          {item.title}
        </span>
        <span className="mt-[5px] block truncate text-[14px] leading-[1.1] font-normal text-fg-2">
          {item.desc}
        </span>
      </span>
    </ItemLink>
  )
}
