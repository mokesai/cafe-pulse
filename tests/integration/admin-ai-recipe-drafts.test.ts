/**
 * MOK-262 — AI recipe drafts that are worth reviewing, with the AI call stubbed.
 *
 * - generating with too little inventory is refused before any AI call, for one product and for a batch;
 * - a draft is out of date once tenant A's recipe inventory changes, but not when tenant B's does;
 * - regenerating with force replaces only that tenant's draft and clears the flag;
 * - an empty draft can't be approved.
 */
import crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { GET as recipesGET } from '@/app/api/admin/cogs/recipes/route'
import { POST as batchPOST } from '@/app/api/admin/cogs/recipes/batches/route'
import { POST as generatePOST } from '@/app/api/admin/cogs/recipes/generate/route'
import { POST as approvePOST } from '@/app/api/admin/cogs/recipes/[id]/approve/route'
import { buildAuthedRequest, cleanupTenant, createTenantForTest, getServiceClient, type TestTenant } from './helpers/tenant'

const db = getServiceClient()
const tag = () => crypto.randomBytes(5).toString('hex').toUpperCase()

let A: TestTenant
let B: TestTenant
const ids: Record<string, string> = {}
let aiCalls = 0

const realFetch = globalThis.fetch

async function insert(t: TestTenant, table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert({ tenant_id: t.id, ...row }).select('id').single()
  if (error || !data) throw new Error(`${table}: ${error?.message}`)
  return data.id as string
}
const ingredient = (t: TestTenant, name: string) =>
  insert(t, 'inventory_items', {
    square_item_id: `manual-${tag()}`, item_name: name, unit_type: 'oz', current_stock: 10, unit_cost: 0.2, item_type: 'ingredient',
  })

const req = (t: TestTenant, method: string, url: string, body?: unknown) => buildAuthedRequest({ tenant: t, method, url, body })
const generate = (t: TestTenant, productIds: string[], force = false) =>
  generatePOST(req(t, 'POST', '/api/admin/cogs/recipes/generate', { product_ids: productIds, force }))
const queue = async (t: TestTenant) => (await recipesGET(req(t, 'GET', '/api/admin/cogs/recipes'))).json()
const draftFor = async (t: TestTenant, productId: string) =>
  (await queue(t)).estimates.find((e: { product_id: string }) => e.product_id === productId)

beforeAll(async () => {
  process.env.OPENROUTER_API_KEY = 'test-key'
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith('https://openrouter.ai/')) {
      aiCalls += 1
      const content = JSON.stringify({
        estimates: [{ inventory_item_id: ids.milk, item_name: 'Milk', quantity: 8, unit: 'oz', confidence: 0.9 }],
        overall_confidence: 0.8,
        reasoning: 'stub',
      })
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
    }
    return realFetch(input, init)
  })

  ;[A, B] = await Promise.all([createTenantForTest('aidraft-a'), createTenantForTest('aidraft-b')])
  ids.milk = await ingredient(A, 'Milk')
  for (const n of ['Espresso beans', 'Sugar']) await ingredient(A, n)
  ids.latte = await insert(A, 'cogs_products', { square_item_id: `ITEM${tag()}`, name: 'Latte' })
  ids.emptyProduct = await insert(A, 'cogs_products', { square_item_id: `ITEM${tag()}`, name: 'Mystery drink' })
  for (const n of ['B1', 'B2', 'B3', 'B4', 'B5']) await ingredient(B, n)
}, 90_000)

afterAll(async () => {
  vi.unstubAllGlobals()
  await cleanupTenant(A)
  await cleanupTenant(B)
}, 60_000)

describe('AI recipe drafts (MOK-262)', () => {
  it('refuses to draft with fewer than 5 ingredients and supplies, before any AI call', async () => {
    const res = await generate(A, [ids.latte])
    expect(res.status).toBe(422)
    expect((await res.json()).error).toMatch(/at least 5/)

    const batch = await batchPOST(req(A, 'POST', '/api/admin/cogs/recipes/batches', { dry_run: true }))
    expect(batch.status).toBe(422)
    expect(aiCalls).toBe(0)

    const q = await queue(A)
    expect(q.min_inventory).toEqual({ have: 3, need: 5 })
  })

  it('drafts once there is enough inventory, and the draft is current', async () => {
    for (const n of ['Vanilla syrup', 'Cocoa']) await ingredient(A, n)
    const res = await generate(A, [ids.latte])
    expect(res.status).toBe(200)
    expect(aiCalls).toBe(1)
    const draft = await draftFor(A, ids.latte)
    expect(draft).toMatchObject({ stale: false, empty: false })
  })

  it("is out of date after tenant A's inventory changes, not tenant B's", async () => {
    await ingredient(B, 'B6')
    expect((await draftFor(A, ids.latte)).stale).toBe(false)

    await db.from('inventory_items').update({ current_stock: 99, unit_cost: 1 }).eq('id', ids.milk)
    expect((await draftFor(A, ids.latte)).stale).toBe(false) // stock and cost don't matter

    await ingredient(A, 'Caramel')
    expect((await draftFor(A, ids.latte)).stale).toBe(true)
  })

  it("regenerating with force replaces A's draft and clears the flag", async () => {
    const before = await draftFor(A, ids.latte)
    const res = await generate(A, [ids.latte], true)
    expect(res.status).toBe(200)
    const after = await draftFor(A, ids.latte)
    expect(after.stale).toBe(false)
    expect(after.generated_at).not.toBe(before.generated_at)
    expect((await queue(B)).estimates).toHaveLength(0)
  })

  it('flags an empty draft and refuses to approve it', async () => {
    const id = await insert(A, 'ai_recipe_estimates', {
      product_id: ids.emptyProduct, square_product_id: `SQ${tag()}`, product_name: 'Mystery drink',
      estimated_ingredients: [], review_status: 'pending', ai_confidence: 0,
    })
    const draft = await draftFor(A, ids.emptyProduct)
    expect(draft).toMatchObject({ empty: true, stale: true })

    const res = await approvePOST(req(A, 'POST', `/api/admin/cogs/recipes/${id}/approve`, {}), { params: Promise.resolve({ id }) })
    expect(res.status).toBe(422)
    const { count } = await db.from('cogs_product_recipes').select('id', { count: 'exact', head: true }).eq('product_id', ids.emptyProduct)
    expect(count).toBe(0)
  })
})
