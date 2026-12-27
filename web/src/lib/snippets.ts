import agentReadme from '../../../packages/agent/README.md?raw'
import mcpReadme from '../../../packages/mcp/README.md?raw'

/** The nth fenced code block under a `## heading`, verbatim. Throws if either is missing so a README edit fails the test. */
export function extractFence(md: string, heading: string, index = 0): string {
  const lines = md.split('\n')
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`)
  if (start < 0) throw new Error(`heading not found: ${heading}`)
  let seen = -1
  let inFence = false
  const body: Array<string> = []
  for (const line of lines.slice(start + 1)) {
    if (!inFence && line.startsWith('## ')) break
    if (line.startsWith('```')) {
      if (inFence) {
        if (seen === index) return body.join('\n')
        inFence = false
      } else {
        inFence = true
        seen++
      }
      continue
    }
    if (inFence && seen === index) body.push(line)
  }
  throw new Error(`fence ${index} not found under: ${heading}`)
}

export interface Snippet {
  id: 'x402' | 'limits' | 'mcp-claude' | 'mcp-json'
  title: string
  file: string
  code: string
  note: string
}

export const SNIPPETS: ReadonlyArray<Snippet> = [
  {
    id: 'x402',
    title: 'Guard x402 payments',
    file: 'agent.ts',
    code: extractFence(agentReadme, 'x402: `doppelX402`'),
    note: 'The hook aborts before the scheme builds or signs the auth entry.',
  },
  {
    id: 'limits',
    title: 'Merchant list and per-payment cap',
    file: 'limits.ts',
    code: extractFence(agentReadme, 'Merchant allowlist and per-payment cap'),
    note: 'These run in the agent process. The on-chain rule above is the one a compromised agent cannot skip.',
  },
  {
    id: 'mcp-claude',
    title: 'Add the MCP server to Claude Code',
    file: 'terminal',
    code: extractFence(mcpReadme, 'Add it to an agent', 0),
    note: 'Read-only: it checks recipients and never signs.',
  },
  {
    id: 'mcp-json',
    title: 'Other MCP clients',
    file: 'mcp.json',
    code: extractFence(mcpReadme, 'Add it to an agent', 1),
    note: 'Cursor, Claude Desktop and any host that reads the common mcpServers shape.',
  },
]
