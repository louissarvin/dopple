/// <reference types="node" />
import { defineConfig, devices } from '@playwright/test'

const PORT = Number(process.env.E2E_PORT ?? 3201)
// Real services only: the local backend and Stellar testnet. Slow on a loaded laptop, so generous timeouts.
export default defineConfig({
  testDir: './e2e',
  // Separate port and output let a run coexist with another agent's run on the same checkout.
  outputDir: process.env.E2E_OUT ?? 'test-results',
  testMatch: /.*\.spec\.ts/,
  globalSetup: './e2e/global-setup.ts',
  timeout: 120_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 1,
  reporter: [['list'], ['json', { outputFile: `${process.env.E2E_OUT ?? 'test-results'}/results.json` }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    channel: 'chrome',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    navigationTimeout: 60_000,
    actionTimeout: 20_000,
  },
  projects: [{ name: 'chrome', use: { ...devices['Desktop Chrome'], channel: 'chrome' } }],
  webServer: {
    // --bypass-lock: Vite 8 refuses a second dev server for the same project, e.g. next to `bun run dev`.
    command: `bunx vite dev --port ${PORT} --strictPort --bypass-lock`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: true,
    timeout: 180_000,
  },
})
