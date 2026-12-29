/**
 * MOK-180 — AI recipe review round trip, with the AI call stubbed.
 *
 * - GET lists products by recipe status (missing / stocked / pending / recipe) and coverage.
 * - generate saves a pending estimate linked to the product (hallucinated items dropped).
 * - approve refuses bad lines (unsupported unit, another tenant's item) with reasons.
 * - approve with edits writes the recipe on the SAME product (no duplicate product), and the
 *   next sale deducts the edited amounts.
 * - re-estimating needs force; approving it ends the old recipe and bumps the version.
 * - reject works; a rejected estimate can't be approved.
 * - tenant B can't see or approve tenant A's estimates.
 */
import crypto from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { GET as listGET } from '@/app/api/admin/cogs/recipes/route'
import { POST as generatePOST } from '@/app/api/admin/cogs/recipes/generate/route'
import { POST as approvePOST } from '@/app/api/admin/cogs/recipes/[id]/approve/route'
import { POST as rejectPOST } from '@/app/api/admin/cogs/recipes/[id]/reject/route'
import { processSalesOrders } from '@/lib/square/sales-sync'
import { buildAuthedRequest, cleanupTenant, createTenantForTest, getServiceClient, type TestTenant } from './helpers/tenant'

const db = getServiceClient()
const tag = () => crypto.randomBytes(5).toString('hex').toUpperCase()

let tenantA: TestTenant
let tenantB: TestTenant
const ids: Record<string, string> = {}
const LATTE_VAR = `VARLATTE${tag()}`
const WATER_VAR = `VARWATER${tag()}`
let aiLines: Array<Record<string, unknown>> = []

const realFetch = globalThis.fetch
beforeAll(async () => {
  process.env.OPENROUTER_API_KEY = 'test-key'
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith('https://openrouter.ai/')) {
      const content = JSON.stringify({ estimates: aiLines, overall_confidence: 0.8, reasoning: 'stub' })
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
    }
    return realFetch(input, init)
  })

  ;[tenantA, tenantB] = await Promise.all([createTenantForTest('airec-a'), createTenantForTest('airec-b')])

  const insert = async (t: TestTenant, table: string, row: Record<string, unknown>) => {
    const { data, error } = await db.from(table).insert({ tenant_id: t.id, ...row }).select('id').single()
    if (error || !data) throw new Error(`${table}: ${error?.message}`)
    return data.id as string
  }
  ids.milk = await insert(tenantA, 'inventory_items', {
    square_item_id: `manual-milk-${tag()}`, item_name: 'Whole milk', unit_type: 'gallon', current_stock: 10, unit_cost: 4, item_type: 'ingredient',
  })
  ids.beans = await insert(tenantA, 'inventory_items', {
    square_item_id: `manual-beans-${tag()}`, item_name: 'Espresso beans', unit_type: 'lb', current_stock: 20, unit_cost: 12, item_type: 'ingredient',
  })
  ids.cup = await insert(tenantA, 'inventory_items', {
    square_item_id: `manual-cup-${tag()}`, item_name: '12oz cup', unit_type: 'each', current_stock: 100, unit_cost: 0.1, item_type: 'supply',
  })
  ids.water = await insert(tenantA, 'inventory_items', {
    square_item_id: WATER_VAR, square_variation_id: WATER_VAR, item_name: 'Bottled water', unit_type: 'each',
    current_stock: 24, unit_cost: 0.5, item_type: 'prepackaged',
  })
  ids.latte = await insert(tenantA, 'cogs_products', { square_item_id: `ITEMLATTE${tag()}`, name: 'Latte' })
  await insert(tenantA, 'cogs_sellables', { square_variation_id: LATTE_VAR, product_id: ids.latte, name: 'Latte 12oz' })
  ids.waterProduct = await insert(tenantA, 'cogs_products', { square_item_id: `ITEMWATER${tag()}`, name: 'Bottled water' })
  await insert(tenantA, 'cogs_sellables', { square_variation_id: WATER_VAR, product_id: ids.waterProduct, name: 'Water' })
  ids.bMilk = await insert(tenantB, 'inventory_items', {
    square_item_id: `manual-bmilk-${tag()}`, item_name: 'B milk', unit_type: 'gallon', current_stock: 10, unit_cost: 4, item_type: 'ingredient',
  })
  // MOK-262: drafting needs at least 5 ingredients and supplies.
  for (const t of [tenantA, tenantB]) {
    for (const name of ['Sugar', 'Vanilla syrup', 'Cocoa powder', 'Chai concentrate', 'Oat milk']) {
      await insert(t, 'inventory_items', {
        square_item_id: `manual-filler-${tag()}`, item_name: name, unit_type: 'oz', current_stock: 10, unit_cost: 0.2, item_type: 'ingredient',
      })
    }
  }
}, 90_000)

afterEach(() => {
  aiLines = []
})

afterAll(async () => {
  vi.unstubAllGlobals()
  await cleanupTenant(tenantA)
  await cleanupTenant(tenantB)
}, 60_000)

const req = (t: TestTenant, method: string, url: string, body?: unknown) =>
  buildAuthedRequest({ tenant: t, method, url, body })

async function list(t: TestTenant) {
  const res = await listGET(req(t, 'GET', '/api/admin/cogs/recipes'))
  expect(res.status).toBe(200)
  return res.json()
}
const generate = (t: TestTenant, body: unknown) => generatePOST(req(t, 'POST', '/api/admin/cogs/recipes/generate', body))
const approve = (t: TestTenant, id: string, body: unknown = {}) =>
  approvePOST(req(t, 'POST', `/api/admin/cogs/recipes/${id}/approve`, body), { params: Promise.resolve({ id }) })
const reject = (t: TestTenant, id: string) =>
  rejectPOST(req(t, 'POST', `/api/admin/cogs/recipes/${id}/reject`, {}), { params: Promise.resolve({ id }) })

const statusOf = (body: { products: Array<{ id: string; status: string }> }, id: string) =>
  body.products.find(p => p.id === id)?.status

describe('AI recipe review (MOK-180)', () => {
  let estimateId: string

  it('lists the latte as missing and bottled water as stocked', async () => {
    const body = await list(tenantA)
    expect(statusOf(body, ids.latte)).toBe('missing')
    expect(statusOf(body, ids.waterProduct)).toBe('stocked')
    expect(body.coverage).toMatchObject({ products_needing_recipe: 1, products_with_recipe: 0, products_pct: 0 })
    expect(body.ingredients.map((i: { id: string }) => i.id)).toContain(ids.milk)
  })

  it('generates a pending estimate linked to the product, dropping made-up items', async () => {
    aiLines = [
      { inventory_item_id: ids.milk, item_name: 'Whole milk', quantity: 8, unit: 'oz', confidence: 0.9 },
      { inventory_item_id: ids.beans, item_name: 'Espresso beans', quantity: 18, unit: 'g', confidence: 0.85 },
      { inventory_item_id: ids.cup, item_name: '12oz cup', quantity: 1, unit: 'each', confidence: 0.95 },
      { inventory_item_id: crypto.randomUUID(), item_name: 'Invented', quantity: 1, unit: 'each', confidence: 0.2 },
    ]
    const res = await generate(tenantA, { product_ids: [ids.latte] })
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.generated_count).toBe(1)
    estimateId = json.data[0].id
    expect(json.data[0].product_id).toBe(ids.latte)
    expect(json.data[0].estimated_ingredients).toHaveLength(3)

    const body = await list(tenantA)
    expect(statusOf(body, ids.latte)).toBe('pending')
    expect(body.estimates.map((e: { id: string }) => e.id)).toContain(estimateId)
  })

  it('refuses an unsupported unit and another tenant\'s item, with reasons', async () => {
    const res = await approve(tenantA, estimateId, {
      approved_ingredients: [
        { inventory_item_id: ids.beans, qty: 2, unit: 'shots' },
        { inventory_item_id: ids.bMilk, qty: 8, unit: 'oz' },
      ],
    })
    expect(res.status).toBe(422)
    expect((await res.json()).details).toHaveLength(2)
  })

  it("tenant B can't see or approve tenant A's estimate", async () => {
    expect((await approve(tenantB, estimateId)).status).toBe(404)
    const body = await list(tenantB)
    expect(body.estimates).toEqual([])
    expect(body.products).toEqual([])
  })

  it('approves with edits onto the same product, and the next sale deducts the edited recipe', async () => {
    const { count: productsBefore } = await db.from('cogs_products').select('*', { count: 'exact', head: true }).eq('tenant_id', tenantA.id)
    const res = await approve(tenantA, estimateId, {
      approved_ingredients: [
        { inventory_item_id: ids.milk, qty: 9.6, unit: 'oz', loss_pct: 0 },
        { inventory_item_id: ids.beans, qty: 18, unit: 'g' },
        { inventory_item_id: ids.cup, qty: 1, unit: 'each' },
      ],
    })
    expect(res.status).toBe(200)
    const { promoted_recipe_id } = await res.json()

    const { data: recipe } = await db.from('cogs_product_recipes').select('product_id, version, approved_by').eq('id', promoted_recipe_id).single()
    expect(recipe).toMatchObject({ product_id: ids.latte, version: 1, approved_by: tenantA.adminUserId })
    const { count: productsAfter } = await db.from('cogs_products').select('*', { count: 'exact', head: true }).eq('tenant_id', tenantA.id)
    expect(productsAfter).toBe(productsBefore)

    const { data: est } = await db.from('ai_recipe_estimates').select('review_status, promoted_recipe_id, approved_ingredients').eq('id', estimateId).single()
    expect(est).toMatchObject({ review_status: 'approved', promoted_recipe_id })
    expect(est?.approved_ingredients).toHaveLength(3)

    expect(statusOf(await list(tenantA), ids.latte)).toBe('recipe')

    const { data: run } = await db.from('inventory_sales_sync_runs').insert({ tenant_id: tenantA.id, status: 'pending' }).select('id').single()
    await processSalesOrders(db, tenantA.id, [{
      id: `itest-airec-${tag()}`, location_id: 'L-TEST', created_at: new Date(Date.now() + 1000).toISOString(),
      line_items: [{ uid: 'u1', catalog_object_id: LATTE_VAR, variation_id: LATTE_VAR, name: 'Latte', quantity: '1' }],
    }], { syncRunId: run!.id })
    const { data: milk } = await db.from('inventory_items').select('current_stock').eq('id', ids.milk).single()
    expect(Number(milk?.current_stock)).toBeCloseTo(10 - 9.6 / 128, 4)
    const { data: beans } = await db.from('inventory_items').select('current_stock').eq('id', ids.beans).single()
    expect(Number(beans?.current_stock)).toBeCloseTo(20 - 18 / 453.59237, 4)
  })

  it('skips re-estimating a product with a recipe unless forced; approving the new one ends the old', async () => {
    aiLines = [{ inventory_item_id: ids.milk, item_name: 'Whole milk', quantity: 10, unit: 'oz', confidence: 0.7 }]
    const skipped = await (await generate(tenantA, { product_ids: [ids.latte] })).json()
    expect(skipped.generated_count).toBe(0)
    expect(skipped.skipped[0].reason).toBe('has_recipe')

    aiLines = [{ inventory_item_id: ids.milk, item_name: 'Whole milk', quantity: 10, unit: 'oz', confidence: 0.7 }]
    const forced = await (await generate(tenantA, { product_ids: [ids.latte], force: true })).json()
    const secondId = forced.data[0].id as string
    expect(forced.data[0].review_status).toBe('pending')

    const res = await approve(tenantA, secondId)
    expect(res.status).toBe(200)
    const { data: recipes } = await db
      .from('cogs_product_recipes')
      .select('version, effective_to')
      .eq('product_id', ids.latte)
      .order('version')
    expect(recipes?.map(r => r.version)).toEqual([1, 2])
    expect(recipes?.[0].effective_to).not.toBeNull()
    expect(recipes?.[1].effective_to).toBeNull()
  })

  it('rejects an estimate, and a rejected estimate cannot be approved', async () => {
    aiLines = [{ inventory_item_id: ids.cup, item_name: '12oz cup', quantity: 1, unit: 'each', confidence: 0.4 }]
    const json = await (await generate(tenantA, { product_ids: [ids.latte], force: true })).json()
    const id = json.data[0].id as string
    expect((await reject(tenantA, id)).status).toBe(200)
    expect((await approve(tenantA, id)).status).toBe(409)
  })

  it('refuses more than 10 products in one request', async () => {
    const res = await generate(tenantA, { product_ids: Array.from({ length: 11 }, () => crypto.randomUUID()) })
    expect(res.status).toBe(400)
  })
})
