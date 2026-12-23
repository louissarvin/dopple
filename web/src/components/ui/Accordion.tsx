import { AnimatePresence, motion } from 'motion/react'
import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { dur, spring } from '@/config/motion'
import { cnm } from '@/utils/style'

export interface AccordionItem {
  q: string
  a: ReactNode
}

/** Plus morphs into a minus. Height and content run on the reference springs. */
export default function Accordion({ items }: { items: Array<AccordionItem> }) {
  const [open, setOpen] = useState<number | null>(0)
  const id = useId()
  return (
    <>
      <ul className="divide-y divide-line">
        {items.map((item, i) => {
          const isOpen = open === i
          return (
            <li key={item.q} className="group/row relative">
              <h3>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={`${id}-${i}`}
                  onClick={() => setOpen(isOpen ? null : i)}
                  className="relative flex w-full items-center justify-between gap-6 py-5 text-left text-[18px] font-[480] tracking-[-0.02em] text-fg-1 focus-visible:outline-offset-4"
                >
                  <span
                    aria-hidden
                    className="absolute inset-x-[-16px] inset-y-2 -z-10 scale-[.96] rounded-xl bg-[color-mix(in_srgb,var(--fg-1)_3%,transparent)] opacity-0 transition-[opacity,transform] duration-(--dur-row) [@media(hover:hover)]:group-hover/row:scale-100 [@media(hover:hover)]:group-hover/row:opacity-100"
                  />
                  {item.q}
                  <span
                    aria-hidden
                    className="relative size-4 shrink-0 text-accent-text"
                  >
                    <span className="absolute inset-x-0 top-1/2 h-[1.5px] -translate-y-1/2 rounded bg-current" />
                    <span
                      className={cnm(
                        'absolute inset-y-0 left-1/2 w-[1.5px] -translate-x-1/2 rounded bg-current transition-transform duration-(--dur-med) ease-(--ease-expo)',
                        isOpen && 'scale-y-0 rotate-90',
                      )}
                    />
                  </span>
                </button>
              </h3>
              <AnimatePresence initial={false}>
                {isOpen ? (
                  <motion.div
                    key="panel"
                    id={`${id}-${i}`}
                    role="region"
                    initial={{ height: 0 }}
                    animate={{ height: 'auto' }}
                    exit={{ height: 0 }}
                    transition={spring.accordionHeight}
                    className="overflow-hidden"
                  >
                    <motion.div
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1, transition: spring.accordionFade }}
                      exit={{ opacity: 0, transition: { duration: dur.micro } }}
                      className="max-w-[62ch] pb-6 text-[16px] leading-[1.55] text-fg-2"
                    >
                      {item.a}
                    </motion.div>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </li>
          )
        })}
      </ul>
    </>
  )
}
