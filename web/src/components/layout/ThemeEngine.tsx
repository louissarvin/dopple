import { useEffect } from 'react'

/** Swaps html[data-theme] to the section crossing the viewport middle (sentinels via IntersectionObserver). */
export default function ThemeEngine() {
  useEffect(() => {
    const root = document.documentElement
    ;(window as Window & { __hydrated?: boolean }).__hydrated = true
    const seen = new WeakSet<Element>()
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting)
            root.dataset.theme =
              (e.target as HTMLElement).dataset.pageTheme ?? 'light'
        }
      },
      { rootMargin: '-50% 0px -50% 0px' },
    )
    const scan = () => {
      for (const el of document.querySelectorAll('[data-page-theme]')) {
        if (!seen.has(el)) {
          seen.add(el)
          io.observe(el)
        }
      }
    }
    scan()
    const mo = new MutationObserver(scan)
    mo.observe(document.body, { childList: true, subtree: true })
    return () => {
      io.disconnect()
      mo.disconnect()
      delete root.dataset.theme
    }
  }, [])
  return null
}
