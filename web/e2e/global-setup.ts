/// <reference types="node" />
// Discovers live test data from the real backend and testnet before the run.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { chromium } from '@playwright/test'
import { FIXTURES, api, check, isListed } from './real'
import type { FullConfig } from '@playwright/test'
import type { Fixtures } from './real'

interface Ev {
  poisoner: string
  target: string
  imitates: string
  realTxHash: string
  txHash: string
}
interface PoisonerDetail {
  registry: { listed: boolean } | null
}

// A cold vite dev server optimizes dependencies on the first browser visits and can reload or mismatch.
async function warmUp(baseURL: string) {
  if (process.env.E2E_NO_WARMUP) return
  const browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage()
  for (const path of ['/', '/check', '/radar', '/radar?tab=campaigns', '/protect', '/agents']) {
    await page.goto(baseURL + path, { timeout: 120_000 }).catch(() => {})
    await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => {})
  }
  await browser.close()
}

// The backend container may be restarting; wait up to 5 minutes for it.
async function backendUp() {
  for (let i = 0; i < 60; i++) {
    const ok = await api('/healthz', undefined, 5_000).then(() => true, () => false)
    if (ok) return
    await new Promise((r) => setTimeout(r, 5_000))
  }
  throw new Error('backend /healthz did not answer within 5 minutes')
}

export default async function globalSetup(config: FullConfig) {
  await backendUp()
  await warmUp(config.projects[0].use.baseURL ?? 'http://localhost:3201')
  const events = await api<{ items: Array<Ev> }>('/v1/events?limit=60')
  const seen = new Set<string>()
  let block: Fixtures['block'] | null = null
  let go: Fixtures['go'] | null = null
  const detected: Array<string> = []

  for (const e of events.items) {
    if (block && detected.length >= 5) break
    if (seen.has(e.poisoner)) continue
    seen.add(e.poisoner)
    const d = await api<PoisonerDetail>(
      `/v1/poisoners/${e.poisoner}`,
      undefined,
      15_000,
    ).catch(() => null)
    if (!d) continue
    if (!d.registry?.listed) {
      if (detected.length < 5) detected.push(e.poisoner)
      continue
    }
    if (block) continue
    const c = await check(e.target, e.poisoner).catch(() => null)
    if (!c) continue
    if (c.verdict !== 'BLOCK' || !c.reasons.some((r) => r.code === 'LOOKALIKE'))
      continue
    if (!(await isListed(e.poisoner))) continue
    const g = await check(e.target, e.imitates).catch(() => null)
    if (g?.verdict !== 'GO') continue
    block = {
      sender: e.target,
      poisoner: e.poisoner,
      imitates: e.imitates,
      realTx: e.realTxHash,
      dustTx: e.txHash,
    }
    go = { sender: e.target, destination: e.imitates }
  }
  if (!block || !go)
    throw new Error('No fast BLOCK pair with an on-chain listing found in the latest 60 events')

  // A detected poisoner that never dusted this sender and imitates none of its counterparties is WARN only.
  let warn: Fixtures['warn'] = null
  for (const candidate of detected) {
    const w = await check(block.sender, candidate).catch(() => null)
    if (w?.verdict === 'WARN') {
      warn = { sender: block.sender, destination: candidate }
      break
    }
  }

  const campaigns = await api<{ items: Array<{ id: string; poisoners: number }> }>(
    '/v1/campaigns?limit=5',
  )
  const campaignId =
    [...campaigns.items].sort((a, b) => a.poisoners - b.poisoners)[0]?.id ?? ''

  const fixtures: Fixtures = {
    block,
    go,
    warn,
    campaignId,
    poisonerDetail: block.poisoner,
    discoveredAt: new Date().toISOString(),
  }
  mkdirSync(dirname(FIXTURES), { recursive: true })
  writeFileSync(FIXTURES, JSON.stringify(fixtures, null, 2))
  console.log('[e2e] fixtures', JSON.stringify(fixtures))
}
