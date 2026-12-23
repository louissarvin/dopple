import { Check, Copy } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { dur, loop } from '@/config/motion'
import { cnm } from '@/utils/style'

export default function CopyButton({
  value,
  label = 'Copy',
  className,
}: {
  value: string
  label?: string
  className?: string
}) {
  const [done, setDone] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setDone(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setDone(false), loop.copyReset)
    } catch {
      setDone(false)
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      aria-label={done ? 'Copied' : label}
      className={cnm(
        'grid size-8 place-items-center rounded-full text-fg-3 transition-colors duration-(--dur-fast) [@media(hover:hover)]:hover:bg-sunken [@media(hover:hover)]:hover:text-fg-1',
        className,
      )}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={done ? 'done' : 'copy'}
          initial={{ opacity: 0, scale: 0.6 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.6 }}
          transition={{ duration: dur.micro, ease: 'easeOut' }}
          className="grid place-items-center"
        >
          {done ? (
            <Check className="size-4 text-go" aria-hidden />
          ) : (
            <Copy className="size-4" aria-hidden />
          )}
        </motion.span>
      </AnimatePresence>
    </button>
  )
}
