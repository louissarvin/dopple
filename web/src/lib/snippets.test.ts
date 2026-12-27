import { describe, expect, it } from 'vitest'
import { SNIPPETS, extractFence } from './snippets'

describe('snippets', () => {
  it('extracts all four blocks from the READMEs', () => {
    expect(SNIPPETS.map((s) => s.id)).toEqual([
      'x402',
      'limits',
      'mcp-claude',
      'mcp-json',
    ])
    for (const s of SNIPPETS) expect(s.code.length).toBeGreaterThan(20)
  })

  it('keeps the x402 hook and the limits object', () => {
    expect(SNIPPETS[0].code).toContain('doppelX402')
    expect(SNIPPETS[1].code).toContain('merchants')
    expect(SNIPPETS[2].code).toContain('claude mcp add doppel')
  })

  it('parses the MCP JSON config', () => {
    const cfg = JSON.parse(SNIPPETS[3].code) as {
      mcpServers: { doppel: { command: string } }
    }
    expect(cfg.mcpServers.doppel.command).toBe('bun')
  })

  it('throws on a missing heading or fence', () => {
    expect(() => extractFence('# a\n', 'nope')).toThrow()
    expect(() => extractFence('## a\ntext\n', 'a')).toThrow()
  })
})
