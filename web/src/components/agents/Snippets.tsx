import GradientBand from '@/components/fx/GradientBand'
import Rise from '@/components/fx/Rise'
import Code from '@/components/ui/Code'
import Panel, { Container } from '@/components/ui/Panel'
import SectionHead from '@/components/ui/SectionHead'
import { SNIPPETS } from '@/lib/snippets'

export default function Snippets() {
  return (
    <Panel
      id="integrate"
      tone="dark"
      backdrop={<GradientBand tone="dark" origin={[0.15, 0]} />}
    >
      <Container className="py-24 md:py-32">
        <SectionHead
          eyebrow="Integrate"
          title="Give your own agent the same guard."
          lead="These are the blocks from the package READMEs, copied as they are. They run from a clone of this repo: @doppel/agent and @doppel/mcp are workspace packages and are not on npm."
        />
        <Rise delay={0.1} className="mt-12 grid gap-8 lg:grid-cols-2">
          {SNIPPETS.map((s) => (
            <div key={s.id} data-snippet={s.id} className="min-w-0">
              <h3 className="mb-3 px-1 text-[17px] font-[480] tracking-[-0.02em] text-fg-1">
                {s.title}
              </h3>
              <Code code={s.code} file={s.file} />
              <p className="mt-3 px-1 text-[14px] text-fg-3">{s.note}</p>
            </div>
          ))}
        </Rise>
      </Container>
    </Panel>
  )
}
