import { useRouter } from '@tanstack/react-router'
import Mark from '@/components/brand/Mark'
import GradientBand from '@/components/fx/GradientBand'
import { Button, ButtonLink } from '@/components/ui/Button'
import Panel, { Container } from '@/components/ui/Panel'

export default function ErrorPage({
  error,
  reset,
}: {
  error?: Error
  reset?: () => void
}) {
  const router = useRouter()
  return (
    <main className="pt-2 md:pt-6">
      <Panel
        tone="dark"
        className="min-h-[calc(100svh-3rem)]"
        backdrop={<GradientBand tone="dark" origin={[0.5, 0]} />}
      >
        <Container className="flex min-h-[inherit] flex-col items-center justify-center gap-5 py-24 text-center">
          <Mark mode="static" className="h-12 w-[60px]" />
          <h1 className="t-display !text-[clamp(2.25rem,1.5rem+3vw,3.5rem)]">
            Something broke on our side
          </h1>
          <p className="t-lead max-w-[46ch]">
            The page hit an unexpected error. Your wallet and funds are not
            involved. Try again, or head back home.
          </p>
          {import.meta.env.DEV && error ? (
            <pre className="max-h-40 w-full max-w-xl overflow-auto rounded-2xl bg-sunken p-3 text-left text-[12px] text-fg-2">
              {error.message}
            </pre>
          ) : null}
          <div className="mt-2 flex gap-3">
            <Button
              onClick={() => (reset ? reset() : void router.invalidate())}
            >
              Try again
            </Button>
            <ButtonLink to="/" variant="soft">
              Home
            </ButtonLink>
          </div>
        </Container>
      </Panel>
    </main>
  )
}
