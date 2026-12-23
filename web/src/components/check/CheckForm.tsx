import { AnimatePresence, motion } from 'motion/react'
import { ArrowRight, Sparkles } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import type { CheckInput } from '@/lib/inputs'
import { dur } from '@/config/motion'
import Card from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { checkInputSchema } from '@/lib/inputs'
import { cnm } from '@/utils/style'

export interface CheckDraft {
  sender: string
  destination: string
  memo: string
}

interface CheckFormProps {
  value: CheckDraft
  onChange: (next: CheckDraft) => void
  onSubmit: (input: CheckInput) => void
  pending: boolean
  /** Fills the form with a real recent poisoning event. Absent while no event is available. */
  onExample?: () => void
}

const inputCls =
  'h-12 w-full rounded-2xl bg-sunken px-4 font-mono text-[13px] tracking-normal text-fg-1 outline-none ring-1 ring-line transition-shadow placeholder:font-sans placeholder:text-fg-4 focus:ring-2 focus:ring-accent aria-[invalid=true]:ring-2 aria-[invalid=true]:ring-block'

export default function CheckForm({
  value,
  onChange,
  onSubmit,
  pending,
  onExample,
}: CheckFormProps) {
  const [errors, setErrors] = useState<
    Partial<Record<keyof CheckDraft, string>>
  >({})

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const parsed = checkInputSchema.safeParse({
      sender: value.sender,
      destination: value.destination,
      ...(value.memo.trim() ? { memo: value.memo.trim() } : {}),
    })
    if (!parsed.success) {
      const next: typeof errors = {}
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as keyof CheckDraft | undefined
        if (key && !next[key]) next[key] = issue.message
      }
      setErrors(next)
      return
    }
    setErrors({})
    onSubmit(parsed.data)
  }

  const field = (
    key: keyof CheckDraft,
    label: string,
    hint: string,
    placeholder: string,
  ) => (
    <div>
      <label
        htmlFor={`check-${key}`}
        className="mb-2 flex items-baseline justify-between text-[14px] font-[480] text-fg-1"
      >
        {label}
        <span className="font-normal text-fg-3">{hint}</span>
      </label>
      <input
        id={`check-${key}`}
        name={key}
        value={value[key]}
        onChange={(e) => onChange({ ...value, [key]: e.target.value })}
        placeholder={placeholder}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        inputMode="text"
        maxLength={key === 'memo' ? 64 : 80}
        aria-invalid={errors[key] ? true : undefined}
        aria-describedby={errors[key] ? `check-${key}-err` : undefined}
        className={cnm(inputCls, key === 'memo' && 'font-sans text-[15px]')}
      />
      <AnimatePresence initial={false}>
        {errors[key] ? (
          <motion.p
            key="err"
            id={`check-${key}-err`}
            role="alert"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: dur.fast }}
            className="mt-2 text-[13px] text-block"
          >
            {errors[key]}
          </motion.p>
        ) : null}
      </AnimatePresence>
    </div>
  )

  return (
    <Card>
      <form onSubmit={submit} noValidate className="flex flex-col gap-5">
        {field(
          'sender',
          'Your address',
          'The wallet that sends',
          'G... or C...',
        )}
        {field(
          'destination',
          'Recipient',
          'The address you are about to pay',
          'G..., M... or C...',
        )}
        {field('memo', 'Memo', 'Optional', 'Text memo, up to 64 characters')}
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={pending}>
            <span
              aria-hidden
              className={cnm(
                'overflow-hidden rounded-full border-2 border-current border-t-transparent transition-[width,margin,opacity] duration-(--dur-fast)',
                pending
                  ? 'mr-2 size-4 w-4 opacity-100'
                  : 'mr-0 size-4 w-0 border-0 opacity-0',
              )}
              style={
                pending ? { animation: 'spin 1s linear infinite' } : undefined
              }
            />
            {pending ? 'Checking' : 'Run check'}
            {pending ? null : <ArrowRight className="size-4" aria-hidden />}
          </Button>
          {onExample ? (
            <Button variant="soft" onClick={onExample} disabled={pending}>
              <Sparkles className="size-4" aria-hidden />
              Try a real poisoning case
            </Button>
          ) : null}
        </div>
      </form>
    </Card>
  )
}
