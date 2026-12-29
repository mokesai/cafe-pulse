/**
 * E2E: AI Recipes on COGS → Base Recipes (MOK-180, MOK-181, MOK-262).
 *
 * Creates two throwaway products through the API, then in the browser:
 *   1. sees them in "Missing a recipe" next to the coverage cards;
 *   2. generates an estimate for one, edits a quantity and approves it with edits;
 *   3. generates and rejects an estimate for the other;
 *   4. opens the batch preview (count and cost) and cancels it, so no batch runs;
 *   5. flags a draft as out of date after an ingredient is added, and regenerates it (MOK-262);
 *   6. shows a size's change on a two-size product, and approving writes that size's override (MOK-261).
 * The products are deleted afterwards (their recipes and estimates go with them).
 *
 * In CI, CI_MOCK_AI_PARSING=true makes the estimate a fixed one with no AI call. Without it
 * (e.g. against staging), Generate makes two real AI calls, about two cents.
 *
 * Role: tenant admin of bigcafe.
 */
import { test, expect, type Page } from '@playwright/test'
import { credentialsFromEnv } from './fixtures/credentials'

const BASE_URL = process.env.TEST_TENANT_BASE_URL || process.env.BASE_URL || 'https://bigcafe.staging.cafepulse.org'
const API_BASE = `${BASE_URL}/api/admin`

async function loginAsAdmin(page: Page) {
  await page.goto(`${BASE_URL}/admin/login`)
  // Let the page settle first: a reload while the dev server compiles would clear the fields.
  await page.waitForLoadState('networkidle')
  const admin = credentialsFromEnv('TEST_TENANT_ADMIN')
  await page.getByLabel(/email/i).fill(admin.email)
  await page.getByLabel(/password/i).fill(admin.password)
  await page.getByRole('button', { name: /sign in/i }).click()
  await page.waitForURL(/\/admin\/dashboard/, { timeout: 15_000 })
}

/**
 * Call the admin API from the logged-in page (same cookies and tenant host as the UI; also works
 * where Node can't resolve *.localhost, e.g. on macOS).
 */
async function api(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(
    async ({ url, method, body }) => {
      const res = await fetch(url, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: res.status, json: await res.json().catch(() => null) }
    },
    { url: `${API_BASE}${path}`, method, body },
  )
}

async function createProduct(page: Page, name: string): Promise<string> {
  const res = await api(page, 'POST', '/cogs/products', {
    square_item_id: `E2E-${name.replace(/\W+/g, '-')}`,
    name,
    category: 'E2E',
  })
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  return res.json.product.id as string
}

async function openAiRecipes(page: Page) {
  await page.goto(`${BASE_URL}/admin/cogs`)
  await page.getByRole('button', { name: 'Base Recipes' }).click()
  await expect(page.getByTestId('ai-recipe-review')).toBeVisible({ timeout: 20_000 })
}

/** The table row for a missing product (expanding the list past the busiest 15 if needed). */
async function missingRow(page: Page, name: string) {
  const showAll = page.getByRole('button', { name: /^Show all \d+/ })
  if (await showAll.isVisible().catch(() => false)) await showAll.click()
  const row = page.getByRole('row').filter({ hasText: name })
  await expect(row).toBeVisible()
  return row
}

const estimateCard = (page: Page, name: string) =>
  page.locator('[data-testid^="estimate-"]:not([data-testid="estimate-batch-panel"])').filter({ hasText: name })

test.describe('COGS — AI Recipes', () => {
  test.describe.configure({ mode: 'serial' })

  const stamp = Date.now()
  const approveName = `E2E Approve Drink ${stamp}`
  const rejectName = `E2E Reject Drink ${stamp}`
  const staleName = `E2E Stale Drink ${stamp}`
  const sizedName = `E2E Sized Drink ${stamp}`
  const created: string[] = []
  const createdInventory: string[] = []

  test.afterAll(async ({ browser }) => {
    if (created.length === 0) return
    const page = await browser.newPage()
    await loginAsAdmin(page)
    for (const id of created) await api(page, 'DELETE', `/cogs/products/${id}`)
    for (const id of createdInventory) await api(page, 'DELETE', `/inventory?id=${id}`)
    await page.close()
  })

  test('lists products missing a recipe with the coverage cards', async ({ page }) => {
    await loginAsAdmin(page)
    created.push(await createProduct(page, approveName), await createProduct(page, rejectName))

    await openAiRecipes(page)
    await expect(page.getByTestId('coverage-products')).toBeVisible()
    await expect(page.getByRole('heading', { name: /Missing a recipe \(\d+\)/ })).toBeVisible()
    await missingRow(page, approveName)
    await missingRow(page, rejectName)
  })

  test('generates an estimate, edits it and approves it', async ({ page }) => {
    await loginAsAdmin(page)
    await openAiRecipes(page)

    const row = await missingRow(page, approveName)
    await row.getByRole('button', { name: 'Generate' }).click()

    const card = estimateCard(page, approveName)
    await expect(card).toBeVisible({ timeout: 45_000 })
    const qty = card.getByLabel('Quantity').first()
    await expect(qty).toBeVisible()
    await qty.fill('2')

    await card.getByRole('button', { name: 'Approve with edits' }).click()
    await expect(page.getByText(`Approved the recipe for ${approveName}.`)).toBeVisible({ timeout: 15_000 })
    await expect(card).toHaveCount(0)

    // The product now has a recipe: it is out of the missing list and listed with a recipe.
    const { json: body } = await api(page, 'GET', '/cogs/recipes')
    const product = body.products.find((p: { id: string }) => p.id === created[0])
    expect(product?.status).toBe('recipe')
  })

  test('generates an estimate and rejects it', async ({ page }) => {
    await loginAsAdmin(page)
    await openAiRecipes(page)

    const row = await missingRow(page, rejectName)
    await row.getByRole('button', { name: 'Generate' }).click()
    const card = estimateCard(page, rejectName)
    await expect(card).toBeVisible({ timeout: 45_000 })

    await card.getByRole('button', { name: 'Reject' }).click()
    await expect(page.getByText(`Rejected the estimate for ${rejectName}.`)).toBeVisible({ timeout: 15_000 })
    await expect(card).toHaveCount(0)
    // Rejected: back in the missing list.
    await missingRow(page, rejectName)
  })

  test('previews the next batch without starting it', async ({ page }) => {
    await loginAsAdmin(page)
    await openAiRecipes(page)

    const panel = page.getByTestId('estimate-batch-panel')
    await expect(panel).toBeVisible()
    const start = panel.getByRole('button', { name: 'Estimate next batch…' })
    test.skip(!(await start.isVisible()), 'A batch is already running for this tenant')

    await start.click()
    await expect(panel.getByText(/Estimate \d+ of \d+ missing products for about \$\d+\.\d{2}/)).toBeVisible({ timeout: 20_000 })
    await expect(panel.getByRole('button', { name: 'Start batch' })).toBeVisible()
    await panel.getByRole('button', { name: 'Cancel' }).click()
    await expect(panel.getByRole('button', { name: 'Start batch' })).toHaveCount(0)

    const { json } = await api(page, 'GET', '/cogs/recipes/batches')
    const batch = json?.batch
    expect(batch?.status ?? 'none').not.toBe('running')
  })

  test('flags a draft made before inventory changed, and regenerates it', async ({ page }) => {
    await loginAsAdmin(page)
    created.push(await createProduct(page, staleName))
    await openAiRecipes(page)

    const row = await missingRow(page, staleName)
    await row.getByRole('button', { name: 'Generate' }).click()
    const card = estimateCard(page, staleName)
    await expect(card).toBeVisible({ timeout: 45_000 })
    await expect(card.getByTestId('draft-stale')).toHaveCount(0)

    // A new ingredient changes the inventory the draft was made from.
    const res = await api(page, 'POST', '/inventory', {
      item_name: `E2E Syrup ${stamp}`, current_stock: 1, unit_cost: 0.1, unit_type: 'oz', item_type: 'ingredient', is_ingredient: true,
    })
    expect(res.status, JSON.stringify(res.json)).toBe(200)
    createdInventory.push(res.json.item.id as string)

    await openAiRecipes(page)
    const staleCard = estimateCard(page, staleName)
    await expect(staleCard.getByTestId('draft-stale')).toBeVisible()
    await staleCard.getByRole('button', { name: 'Regenerate' }).click()
    await expect(estimateCard(page, staleName).getByTestId('draft-stale')).toHaveCount(0, { timeout: 45_000 })
  })

  test('shows a change for the other size, and approving writes its override', async ({ page }) => {
    await loginAsAdmin(page)
    const productId = await createProduct(page, sizedName)
    created.push(productId)
    const sellableIds: string[] = []
    for (const size of ['A Regular', 'B Large']) {
      const res = await api(page, 'POST', '/cogs/sellables', {
        square_variation_id: `E2E-VAR-${stamp}-${size.replace(/\W+/g, '')}`, product_id: productId, name: size,
      })
      expect(res.status, JSON.stringify(res.json)).toBe(200)
      sellableIds.push(res.json.sellable.id as string)
    }
    await openAiRecipes(page)

    const row = await missingRow(page, sizedName)
    await row.getByRole('button', { name: 'Generate' }).click()
    const card = estimateCard(page, sizedName)
    await expect(card).toBeVisible({ timeout: 45_000 })
    const changes = card.getByTestId('variation-changes')
    await expect(changes).toBeVisible()
    await expect(changes.getByText('B Large:')).toBeVisible()

    await card.getByRole('button', { name: /^Approve/ }).click()
    await expect(page.getByText(`Approved the recipe for ${sizedName}.`)).toBeVisible({ timeout: 15_000 })

    const { json } = await api(page, 'GET', `/cogs/sellable-overrides?sellableId=${sellableIds[1]}`)
    expect(json.overrides).toHaveLength(1)
  })
})
