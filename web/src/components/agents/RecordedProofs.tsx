import { RefreshCw } from 'lucide-react'
import type { ProofRow } from '@/lib/agentProofs.server'
import GradientBand from '@/components/fx/GradientBand'
import Rise from '@/components/fx/Rise'
import { Button } from '@/components/ui/Button'
import ExternalLink from '@/components/ui/ExternalLink'
import Panel, { Container } from '@/components/ui/Panel'
import SectionHead from '@/components/ui/SectionHead'
import { ErrorState, Skeleton } from '@/components/ui/States'
import { useAgentProofs } from '@/hooks/useDoppelData'
import { POLICY_NAMES } from '@/lib/agent/constants'
import { cnm } from '@/utils/style'

const GROUPS: Array<{ id: ProofRow['group']; title: string }> = [
  { id: 'agent-wallet', title: 'Spending limit and Doppel on an agent rule' },
  { id: 'allowlist', title: 'On-chain merchant allowlist' },
  { id: 'x402', title: 'x402 paid check' },
]

const VERDICT: Record<ProofRow['verdict'], { label: string; cls: string }> = {
  match: { label: 'Matches', cls: 'bg-go-bg text-go' },
  'status-only': { label: 'Status matches', cls: 'bg-warn-bg text-warn' },
  mismatch: { label: 'Differs', cls: 'bg-block-bg text-block' },
  unchecked: { label: 'Not checked', cls: 'bg-sunken text-fg-3' },
}

const SOURCE: Record<string, string> = {
  rpc: 'RPC',
  'stellar.expert': 'stellar.expert',
  horizon: 'Horizon',
}

function expectedText(r: ProofRow): string {
  if (r.expected.status === 'SUCCESS') return 'SUCCESS'
  const by = r.expected.contract
    ? (POLICY_NAMES[r.expected.contract] ?? 'a contract')
    : 'a contract'
  return `FAILED #${r.expected.code} from the ${by}`
}

function Row({ r }: { r: ProofRow }) {
  const v = VERDICT[r.verdict]
  return (
    <li
      data-verdict={r.verdict}
      className="flex flex-col gap-2 rounded-2xl bg-surface px-4 py-3 ring-1 ring-line md:flex-row md:items-center md:justify-between md:gap-6"
    >
      <div className="min-w-0">
        <p className="text-[14.5px] leading-[1.45] text-fg-1">{r.label}</p>
        <p className="mt-0.5 text-[13px] text-fg-3">
          Recorded: {expectedText(r)}
          {r.observed ? ` · read from ${SOURCE[r.observed.source]}` : ''}
          {r.verdict === 'status-only'
            ? ' · Horizon does not carry the error code'
            : ''}
          {r.note ? ` · ${r.note}` : ''}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <span
          className={cnm(
            'rounded-full px-2.5 py-0.5 text-[12px] font-[500]',
            v.cls,
          )}
        >
          {v.label}
        </span>
        <ExternalLink
          href={r.url}
          className="font-mono text-[13px]"
          aria-label={`Transaction ${r.hash}`}
        >
          {r.hash.slice(0, 8)}
        </ExternalLink>
      </div>
    </li>
  )
}

export default function RecordedProofs() {
  const q = useAgentProofs()
  const rows = q.data?.rows ?? []
  const checkedAt = q.data
    ? `${q.data.checkedAt.slice(0, 16).replace('T', ' ')} UTC`
    : null
  const loose = rows.some((r) => r.verdict === 'unchecked')

  return (
    <Panel
      id="proofs"
      tone="mist"
      backdrop={<GradientBand tone="light" origin={[0.85, 0]} />}
    >
      <Container className="py-24 md:py-32">
        <SectionHead
          eyebrow="Recorded proofs"
          title="The same refusals, on chain."
          lead="These 13 testnet transactions come from the recorded runs. The server re-reads each one from Stellar and compares its status and error code with what was recorded."
        />
        <Rise delay={0.1} className="mt-12 flex flex-col gap-10">
          {q.isPending ? (
            <Skeleton className="h-[420px] rounded-[24px]" />
          ) : q.isError ? (
            <ErrorState
              title="The recorded transactions could not be re-checked"
              message="Stellar testnet did not answer. The transactions are still listed in proofs/ and on stellar.expert."
              onRetry={() => void q.refetch()}
              retrying={q.isFetching}
            />
          ) : (
            <>
              {GROUPS.map((g) => {
                const list = rows.filter((r) => r.group === g.id)
                return (
                  <section key={g.id} aria-label={g.title}>
                    <p className="t-eyebrow mb-3">
                      {g.title} ({list.length})
                    </p>
                    <ul
                      className="flex flex-col gap-2"
                      data-testid={`proofs-${g.id}`}
                    >
                      {list.map((r) => (
                        <Row key={r.hash} r={r} />
                      ))}
                    </ul>
                  </section>
                )
              })}
              <div className="flex flex-wrap items-center gap-3 text-[13px] text-fg-3">
                {checkedAt ? (
                  <span>
                    Checked {checkedAt}. Results are cached for up to 10
                    minutes.
                  </span>
                ) : null}
                {loose ? (
                  <Button
                    variant="soft"
                    size="sm"
                    onClick={() => void q.refetch()}
                    disabled={q.isFetching}
                  >
                    <RefreshCw
                      className={cnm(
                        'size-3.5',
                        q.isFetching &&
                          'animate-spin motion-reduce:animate-none',
                      )}
                      aria-hidden
                    />
                    Check again
                  </Button>
                ) : null}
              </div>
            </>
          )}
        </Rise>
      </Container>
    </Panel>
  )
}
