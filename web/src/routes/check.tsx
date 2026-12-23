import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import type { CheckDraft } from '@/components/check/CheckForm'
import CheckForm from '@/components/check/CheckForm'
import CheckResult from '@/components/check/CheckResult'
import PageShell from '@/components/layout/PageShell'
import Mark from '@/components/brand/Mark'
import Card from '@/components/ui/Card'
import { ErrorState } from '@/components/ui/States'
import { useCheck, useEvents } from '@/hooks/useDoppelData'
import { checkInputSchema } from '@/lib/inputs'
import { DoppelApiError } from '@/lib/result'

const search = z.object({
  sender: z.string().max(80).optional(),
  destination: z.string().max(80).optional(),
})

export const Route = createFileRoute('/check')({
  validateSearch: search,
  head: () => ({ meta: [{ title: 'Check an address | Doppel' }] }),
  component: CheckPage,
})

function CheckPage() {
  const params = Route.useSearch()
  const [draft, setDraft] = useState<CheckDraft>({
    sender: params.sender ?? '',
    destination: params.destination ?? '',
    memo: '',
  })
  const check = useCheck()
  const resultRef = useRef<HTMLDivElement>(null)
  const events = useEvents({ limit: 12 })
  const sample = events.data?.pages[0]?.items[0]

  // A shared link with both addresses runs the check once on arrival.
  const auto = useRef(false)
  useEffect(() => {
    if (auto.current) return
    const parsed = checkInputSchema.safeParse({
      sender: params.sender,
      destination: params.destination,
    })
    if (!parsed.success) return
    auto.current = true
    check.mutate(parsed.data)
  }, [params.sender, params.destination, check])

  useEffect(() => {
    if (check.data)
      resultRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      })
  }, [check.data])

  const err = check.error
  return (
    <PageShell
      eyebrow="Check"
      title="Paste it before you pay it."
      lead="Enter your address and the one you are about to send to. Doppel compares it with who you have paid before, the live threat feed and the on-chain registry."
    >
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:items-start">
        <CheckForm
          value={draft}
          onChange={setDraft}
          pending={check.isPending}
          onSubmit={(input) => check.mutate(input)}
          onExample={
            sample
              ? () => {
                  setDraft({
                    sender: sample.target,
                    destination: sample.poisoner,
                    memo: '',
                  })
                  check.reset()
                }
              : undefined
          }
        />
        <div ref={resultRef} className="scroll-mt-28">
          {check.isPending ? (
            <Card
              role="status"
              className="flex min-h-[260px] flex-col items-center justify-center gap-4 text-fg-3"
            >
              <Mark mode="loop" className="h-12 w-[60px]" />
              <p className="text-[14px]">
                Comparing with payment history, the feed and the registry
              </p>
            </Card>
          ) : check.data ? (
            <CheckResult
              result={check.data}
              destination={check.variables.destination}
            />
          ) : err ? (
            <Card icon="protect" className="p-0 md:p-0">
              <ErrorState
                title={
                  err instanceof DoppelApiError && err.code === 'INVALID_INPUT'
                    ? 'That input was rejected'
                    : 'The check could not run'
                }
                message={err.message}
                onRetry={() => check.mutate(check.variables)}
                retrying={check.isPending}
              />
            </Card>
          ) : (
            <div className="rounded-[28px] border border-dashed border-line-strong p-8 text-[15px] text-fg-3">
              <p className="text-fg-2">What you get back</p>
              <ul className="mt-3 list-disc space-y-1.5 pl-5">
                <li>A GO, WARN or BLOCK verdict with the reasons behind it</li>
                <li>
                  The imitated address, with the matching characters highlighted
                </li>
                <li>Whether the recipient is listed on the testnet registry</li>
                <li>Links to the evidence on Stellar Expert</li>
              </ul>
            </div>
          )}
        </div>
      </div>
    </PageShell>
  )
}
