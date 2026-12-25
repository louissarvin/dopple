import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRouteWithContext,
} from '@tanstack/react-router'
import appCss from '../styles.css?url'
import type { QueryClient } from '@tanstack/react-query'
import ErrorPage from '@/components/ErrorPage'
import NotFound from '@/components/NotFound'
import Footer from '@/components/layout/Footer'
import Header from '@/components/layout/Header'
import Loader from '@/components/layout/Loader'
import RouteFocus from '@/components/layout/RouteFocus'
import ThemeEngine from '@/components/layout/ThemeEngine'
import { config } from '@/config'

interface RouterContext {
  queryClient: QueryClient
}

export const Route = createRootRouteWithContext<RouterContext>()({
  errorComponent: ({ error, reset }) => (
    <ErrorPage
      error={error instanceof Error ? error : undefined}
      reset={reset}
    />
  ),
  notFoundComponent: NotFound,
  pendingComponent: Loader,
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'Doppel | Address poisoning firewall for Stellar' },
      { name: 'description', content: config.appDescription },
      { name: 'theme-color', content: '#24103D' },
      { property: 'og:title', content: 'Doppel' },
      { property: 'og:description', content: config.appDescription },
      { property: 'og:type', content: 'website' },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', type: 'image/svg+xml', href: '/brand/doppel-mark.svg' },
    ],
  }),
  shellComponent: RootDocument,
  component: RootLayout,
})

// Static string, no user input: marks JS as available so reveal states can hide text safely.
// If hydration has not finished after 4s, drop the flag so hidden reveal states become visible.
const JS_FLAG =
  "document.documentElement.classList.add('js');setTimeout(function(){if(!window.__hydrated)document.documentElement.classList.remove('js')},4000)"

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
        <script dangerouslySetInnerHTML={{ __html: JS_FLAG }} />
      </head>
      <body>
        <ThemeEngine />
        <RouteFocus />
        {children}
        <Scripts />
      </body>
    </html>
  )
}

function RootLayout() {
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-mist"
      >
        Skip to content
      </a>
      <Header />
      <div id="main" className="pt-0">
        <Outlet />
      </div>
      <Footer />
    </>
  )
}
