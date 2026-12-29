/**
 * MOK-181 — background batches of AI recipe estimates, with the AI call stubbed.
 *
 * - a dry run previews the missing products and a cost, and writes nothing;
 * - a batch writes pending estimates for products missing a recipe, skipping products with a
 *   recipe or a pending estimate;
 * - running the batch again, or starting another, never calls the AI twice for a product;
 * - one running batch per tenant; resume continues a batch that stopped partway;
 * - generate skips a product with a pending estimate unless forced;
 * - tenant B can't see or resume tenant A's batch, and A's batch never touches B's products.
 */
import crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { GET as batchGET, POST as batchPOST } from '@/app/api/admin/cogs/recipes/batches/route'
import { POST as resumePOST } from '@/app/api/admin/cogs/recipes/batches/[id]/resume/route'
import { POST as generatePOST } from '@/app/api/admin/cogs/recipes/generate/route'
import { processEstimateBatch } from '@/lib/cogs/estimate-batches'
import { buildAuthedRequest, cleanupTenant, createTenantForTest, getServiceClient, type TestTenant } from './helpers/tenant'

const db = getServiceClient()
const tag = () => crypto.randomBytes(5).toString('hex').toUpperCase()

let tenantA: TestTenant
let tenantB: TestTenant
const ids: Record<string, string> = {}
let aiCalls = 0

const realFetch = globalThis.fetch
beforeAll(async () => {
  process.env.OPENROUTER_API_KEY = 'test-key'
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith('https://openrouter.ai/')) {
      aiCalls += 1
      const content = JSON.stringify({
        estimates: [{ inventory_item_id: ids.milk, item_name: 'Whole milk', quantity: 8, unit: 'oz', confidence: 0.9 }],
        overall_confidence: 0.8,
        reasoning: 'stub',
      })
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
    }
    return realFetch(input, init)
  })

  ;[tenantA, tenantB] = await Promise.all([createTenantForTest('aibatch-a'), createTenantForTest('aibatch-b')])

  const insert = async (t: TestTenant, table: string, row: Record<string, unknown>) => {
    const { data, error } = await db.from(table).insert({ tenant_id: t.id, ...row }).select('id').single()
    if (error || !data) throw new Error(`${table}: ${error?.message}`)
    return data.id as string
  }
  ids.milk = await insert(tenantA, 'inventory_items', {
    square_item_id: `manual-milk-${tag()}`, item_name: 'Whole milk', unit_type: 'gallon', current_stock: 10, unit_cost: 4, item_type: 'ingredient',
  })
  for (const name of ['Latte', 'Mocha', 'Chai', 'Has recipe', 'Has pending']) {
    ids[name] = await insert(tenantA, 'cogs_products', { square_item_id: `ITEM${tag()}`, name })
  }
  await insert(tenantA, 'cogs_product_recipes', {
    product_id: ids['Has recipe'], effective_from: '2026-01-01T00:00:00Z', yield_qty: 1, yield_unit: 'each',
  })
  await insert(tenantA, 'ai_recipe_estimates', {
    product_id: ids['Has pending'], square_product_id: `SQ${tag()}`, product_name: 'Has pending',
    estimated_ingredients: [], review_status: 'pending',
  })
  ids.bProduct = await insert(tenantB, 'cogs_products', { square_item_id: `ITEMB${tag()}`, name: 'B latte' })
  // MOK-262: drafting needs at least 5 ingredients and supplies.
  for (const t of [tenantA, tenantB]) {
    for (const name of ['Sugar', 'Vanilla syrup', 'Cocoa powder', 'Chai concentrate', 'Oat milk']) {
      await insert(t, 'inventory_items', {
        square_item_id: `manual-filler-${tag()}`, item_name: name, unit_type: 'oz', current_stock: 10, unit_cost: 0.2, item_type: 'ingredient',
      })
    }
  }
}, 90_000)

afterAll(async () => {
  vi.unstubAllGlobals()
  await cleanupTenant(tenantA)
  await cleanupTenant(tenantB)
}, 60_000)

const req = (t: TestTenant, method: string, url: string, body?: unknown) => buildAuthedRequest({ tenant: t, method, url, body })
const startBatch = (t: TestTenant, body: unknown) => batchPOST(req(t, 'POST', '/api/admin/cogs/recipes/batches', body))
const latest = async (t: TestTenant) => (await (await batchGET(req(t, 'GET', '/api/admin/cogs/recipes/batches'))).json()).batch
const resume = (t: TestTenant, id: string) =>
  resumePOST(req(t, 'POST', `/api/admin/cogs/recipes/batches/${id}/resume`, {}), { params: Promise.resolve({ id }) })

async function waitForBatchDone(t: TestTenant) {
  for (let i = 0; i < 60; i++) {
    const b = await latest(t)
    if (b?.status === 'done') return b
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error('batch did not finish')
}

const MISSING = () => [ids.Latte, ids.Mocha, ids.Chai].sort()

describe('AI recipe estimate batches (MOK-181)', () => {
  let batchId: string

  it('previews the missing products and a cost without writing anything', async () => {
    const res = await startBatch(tenantA, { dry_run: true })
    expect(res.status).toBe(200)
    const { preview } = await res.json()
    expect([...preview.product_ids].sort()).toEqual(MISSING())
    expect(preview.missing_total).toBe(3)
    expect(preview.estimated_cost_usd).toBeGreaterThan(0)
    expect(await latest(tenantA)).toBeNull()
    expect(aiCalls).toBe(0)
  })

  it('estimates each missing product once and skips ones with a recipe or a pending estimate', async () => {
    const res = await startBatch(tenantA, {})
    expect(res.status).toBe(202)
    batchId = (await res.json()).batch_id

    const batch = await waitForBatchDone(tenantA)
    expect(batch).toMatchObject({ id: batchId, total: 3, counts: { done: 3, skipped: 0, failed: 0, queued: 0, running: 0 } })
    expect(aiCalls).toBe(3)

    const { data: estimates } = await db
      .from('ai_recipe_estimates')
      .select('product_id, review_status')
      .eq('tenant_id', tenantA.id)
      .in('product_id', MISSING())
    expect(estimates).toHaveLength(3)
    expect(estimates!.every(e => e.review_status === 'pending')).toBe(true)
  })

  it('running the batch again, or starting another, never calls the AI twice', async () => {
    const again = await processEstimateBatch(db, tenantA.id, batchId)
    expect(again.processed).toBe(0)

    const res = await startBatch(tenantA, {})
    expect(res.status).toBe(422)
    expect(aiCalls).toBe(3)
  })

  it('re-checks each product just before the AI call', async () => {
    // A batch queued before someone estimated the product by hand: the item is skipped, not re-paid.
    const { data: batch } = await db
      .from('ai_recipe_estimate_batches')
      .insert({ tenant_id: tenantA.id, total: 1 })
      .select('id')
      .single()
    await db.from('ai_recipe_estimate_batch_items').insert({ tenant_id: tenantA.id, batch_id: batch!.id, product_id: ids.Latte, position: 0 })

    const result = await processEstimateBatch(db, tenantA.id, batch!.id)
    expect(result).toMatchObject({ processed: 1, skipped: 1, done: 0, finished: true })
    expect(aiCalls).toBe(3)
    const { data: item } = await db.from('ai_recipe_estimate_batch_items').select('status, skip_reason').eq('batch_id', batch!.id).single()
    expect(item).toMatchObject({ status: 'skipped', skip_reason: 'has_pending_estimate' })
  })

  it('allows one running batch per tenant, and resume continues it', async () => {
    const chai = ids.Chai
    await db.from('ai_recipe_estimates').delete().eq('tenant_id', tenantA.id).eq('product_id', chai)
    const { data: stuck } = await db
      .from('ai_recipe_estimate_batches')
      .insert({ tenant_id: tenantA.id, total: 1 })
      .select('id')
      .single()
    await db.from('ai_recipe_estimate_batch_items').insert({ tenant_id: tenantA.id, batch_id: stuck!.id, product_id: chai, position: 0 })

    const blocked = await startBatch(tenantA, {})
    expect(blocked.status).toBe(409)
    expect((await blocked.json()).batch_id).toBe(stuck!.id)

    // Tenant B can't see or resume it.
    expect(await latest(tenantB)).toBeNull()
    expect((await resume(tenantB, stuck!.id)).status).toBe(404)

    expect((await resume(tenantA, stuck!.id)).status).toBe(202)
    const done = await waitForBatchDone(tenantA)
    expect(done).toMatchObject({ id: stuck!.id, counts: { done: 1 } })
    expect(aiCalls).toBe(4)
    expect((await resume(tenantA, stuck!.id)).status).toBe(409)
  })

  it('generate skips a product with a pending estimate unless forced', async () => {
    const res = await generatePOST(req(tenantA, 'POST', '/api/admin/cogs/recipes/generate', { product_ids: [ids.Mocha] }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.generated_count).toBe(0)
    expect(body.skipped).toEqual([{ id: ids.Mocha, name: 'Mocha', reason: 'has_pending_estimate' }])
    expect(aiCalls).toBe(4)

    const forced = await generatePOST(req(tenantA, 'POST', '/api/admin/cogs/recipes/generate', { product_ids: [ids.Mocha], force: true }))
    expect((await forced.json()).generated_count).toBe(1)
    expect(aiCalls).toBe(5)
  })

  it("never touches tenant B's products", async () => {
    const { count } = await db.from('ai_recipe_estimates').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantB.id)
    expect(count).toBe(0)
    const { count: items } = await db
      .from('ai_recipe_estimate_batch_items')
      .select('id', { count: 'exact', head: true })
      .eq('product_id', ids.bProduct)
    expect(items).toBe(0)
  })
})
