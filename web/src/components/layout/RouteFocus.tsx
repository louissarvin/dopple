import { useRouter } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'

/**
 * After a client navigation to a different path, move focus to the new page's h1 and announce
 * the title. Same-path changes (hash, search, tabs, auto-run) and the first load leave focus alone.
 */
export default function RouteFocus() {
  const router = useRouter()
  const [announce, setAnnounce] = useState('')
  const lastPath = useRef('')

  useEffect(() => {
    let raf = 0
    lastPath.current = router.state.location.pathname
    const off = router.subscribe('onResolved', (e) => {
      // The initial load never fires onResolved, so pathChanged alone means a client navigation.
      // Act only when the committed location really moved (preloads and invalidations also resolve).
      const now = router.state.location.pathname
      if (!e.pathChanged || now === lastPath.current) return
      lastPath.current = now
      cancelAnimationFrame(raf)
      // Wait for the new route to paint so the h1 and document.title are current.
      raf = requestAnimationFrame(() => {
        raf = requestAnimationFrame(() => {
          const h1 = document.querySelector<HTMLElement>('main h1, h1')
          if (h1) {
            h1.tabIndex = -1
            h1.focus({ preventScroll: true })
          }
          setAnnounce(document.title)
        })
      })
    })
    return () => {
      cancelAnimationFrame(raf)
      off()
    }
  }, [router])

  return (
    <div role="status" aria-live="polite" className="sr-only">
      {announce}
    </div>
  )
}
