/**
 * E2E: COGS → Margins (MOK-184). Read-only.
 *
 *   1. /admin/cogs?tab=margins opens the Margins view directly (the dashboard links there);
 *   2. the counts match the API's summary and the table has a row per item;
 *   3. a status filter shows only rows with that status.
 *
 * The margin math is covered by unit and integration tests; this checks the page wiring.
 * Role: tenant admin of bigcafe.
 */
import { test, expect, type Page } from '@playwright/test'
import { credentialsFromEnv } from './fixtures/credentials'

const BASE_URL = process.env.TEST_TENANT_BASE_URL || process.env.BASE_URL || 'https://bigcafe.staging.cafepulse.org'

async function loginAsAdmin(page: Page) {
  await page.goto(`${BASE_URL}/admin/login`)
  await page.waitForLoadState('networkidle')
  const admin = credentialsFromEnv('TEST_TENANT_ADMIN')
  await page.getByLabel(/email/i).fill(admin.email)
  await page.getByLabel(/password/i).fill(admin.password)
  await page.getByRole('button', { name: /sign in/i }).click()
  await page.waitForURL(/\/admin\/dashboard/, { timeout: 15_000 })
}

type Summary = Record<'total' | 'ok' | 'above_target' | 'no_price' | 'no_recipe' | 'incomplete_cost', number>

async function marginSummary(page: Page): Promise<{ status: number; summary: Summary | null }> {
  return page.evaluate(async url => {
    const res = await fetch(url)
    const body = await res.json().catch(() => null)
    return { status: res.status, summary: body?.data?.summary ?? null }
  }, `${BASE_URL}/api/admin/cogs/margins`)
}

test.describe('COGS margins (MOK-184)', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page)
  })

  test('opens from ?tab=margins and matches the API counts', async ({ page }) => {
    await page.goto(`${BASE_URL}/admin/cogs?tab=margins`)
    const panel = page.getByTestId('margins-panel')
    await expect(panel).toBeVisible({ timeout: 30_000 })
    await expect(panel.getByRole('heading', { name: 'Menu margins' })).toBeVisible()

    const { status, summary } = await marginSummary(page)
    expect(status).toBe(200)
    expect(summary).not.toBeNull()

    for (const key of ['above_target', 'ok', 'incomplete_cost', 'no_price', 'no_recipe'] as const) {
      await expect(page.getByTestId(`margins-count-${key}`).locator('dd')).toHaveText(String(summary![key]))
    }
    await expect(page.getByTestId('margin-row')).toHaveCount(summary!.total)
  })

  test('filters rows by status', async ({ page }) => {
    await page.goto(`${BASE_URL}/admin/cogs?tab=margins`)
    await expect(page.getByTestId('margins-panel')).toBeVisible({ timeout: 30_000 })
    const { summary } = await marginSummary(page)

    await page.getByRole('button', { name: 'No recipe', exact: true }).click()
    const rows = page.getByTestId('margin-row')
    await expect(rows).toHaveCount(summary!.no_recipe)
    if (summary!.no_recipe === 0) {
      await expect(page.getByText('No items match this filter.')).toBeVisible()
    } else {
      for (const status of await rows.evaluateAll(els => els.map(e => e.getAttribute('data-status')))) {
        expect(status).toBe('no_recipe')
      }
    }
  })
})
