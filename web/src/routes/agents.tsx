import { createFileRoute } from '@tanstack/react-router'
import AgentRunner from '@/components/agents/AgentRunner'
import RecordedProofs from '@/components/agents/RecordedProofs'
import Snippets from '@/components/agents/Snippets'
import PageShell from '@/components/layout/PageShell'

export const Route = createFileRoute('/agents')({
  head: () => ({ meta: [{ title: 'For agents | Doppel' }] }),
  component: AgentsPage,
})

function AgentsPage() {
  return (
    <>
      <PageShell
        eyebrow="For agents"
        title="Watch an agent wallet say no."
        lead="A throwaway smart account with a spending limit, an on-chain allowlist and Doppel on one rule. Press Run: your browser sends the payments that should land and simulates the ones the wallet refuses, all on Stellar testnet."
      >
        <AgentRunner />
      </PageShell>
      <RecordedProofs />
      <Snippets />
    </>
  )
}
