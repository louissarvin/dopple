import { test as base, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

export const SHOTS = new URL('../../doppel/design/shots/e2e/', import.meta.url).pathname

// Collects console errors, page errors and failed responses; console.spec.ts asserts none per route.
export const test = base.extend<{ consoleErrors: Array<string> }>({
  consoleErrors: [
    async ({ page }, use) => {
      const errors: Array<string> = []
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text())
        if (m.type() === 'warning') errors.push(`warning: ${m.text()}`)
      })
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
      page.on('response', (r) => {
        if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`)
      })
      await use(errors)
    },
    { auto: true },
  ],
})
export { expect }

/** Waits until React hydrated the page, so typed input is not wiped and forms are not submitted natively. */
export async function ready(page: Page) {
  await page.waitForLoadState('load')
  await expect(page.locator('header')).toBeVisible()
  await page.waitForFunction(
    () => {
      const el = document.querySelector('main') ?? document.querySelector('header')
      return !!el && Object.keys(el).some((k) => k.startsWith('__reactFiber'))
    },
    undefined,
    { timeout: 60_000 },
  )
}

/** Reads the screen-reader text of a RollNumber inside the stat labelled `label`. */
export async function statValue(page: Page, scope: string, label: string | RegExp) {
  const cell = page.locator(`${scope} div`, {
    has: typeof label === 'string' ? page.getByText(label, { exact: true }) : page.locator('dt', { hasText: label }),
  })
  const text = await cell.last().locator('.sr-only').first().textContent()
  return Number((text ?? '').replace(/[^\d]/g, ''))
}

export const near = (actual: number, expected: number) =>
  Math.abs(actual - expected) <= Math.max(500, expected * 0.02)
