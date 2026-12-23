import type { ReactNode } from 'react'
import GradientBand from '@/components/fx/GradientBand'
import Rise from '@/components/fx/Rise'
import Reveal from '@/components/fx/Reveal'
import Panel, { Container } from '@/components/ui/Panel'

interface PageShellProps {
  eyebrow: string
  title: string
  lead: ReactNode
  children: ReactNode
  actions?: ReactNode
}

/** Shared frame for the app pages: one light panel under the fixed header. */
export default function PageShell({
  eyebrow,
  title,
  lead,
  children,
  actions,
}: PageShellProps) {
  return (
    <main className="pt-16 min-[980px]:pt-[82px]">
      <Panel
        tone="light"
        backdrop={
          <GradientBand
            tone="light"
            from="top"
            origin={[0.5, 1]}
            intensity={1.3}
          />
        }
      >
        <Container className="pt-16 pb-20 md:pt-24 md:pb-28">
          <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-6">
            <div className="max-w-[720px]">
              <p className="t-eyebrow mb-4">{eyebrow}</p>
              <Reveal
                as="h1"
                immediate
                className="t-display !text-[clamp(2.25rem,1.5rem+3vw,3.5rem)] !font-[500] !tracking-[-0.04em]"
                text={title}
              />
              <p className="t-lead mt-5 max-w-[56ch]">{lead}</p>
            </div>
            {actions}
          </div>
          <Rise delay={0.1} className="mt-12 md:mt-14">
            {children}
          </Rise>
        </Container>
      </Panel>
    </main>
  )
}
