/**
 * MOK-261: AI drafts propose per-variation changes (size swaps, scaled milk, multi-packs), and
 * approving writes them as sellable recipe overrides that the next sale deducts.
 * A hand-entered override is kept unless the reviewer chooses to replace it.
 */
import crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { GET as listGET } from '@/app/api/admin/cogs/recipes/route'
import { POST as generatePOST } from '@/app/api/admin/cogs/recipes/generate/route'
import { POST as approvePOST } from '@/app/api/admin/cogs/recipes/[id]/approve/route'
import { processSalesOrders } from '@/lib/square/sales-sync'
import { buildAuthedRequest, cleanupTenant, createTenantForTest, getServiceClient, type TestTenant } from './helpers/tenant'

const db = getServiceClient()
const tag = () => crypto.randomBytes(5).toString('hex').toUpperCase()

let tenantA: TestTenant
let tenantB: TestTenant
const ids: Record<string, string> = {}
const VAR = { tall: `VART${tag()}`, grande: `VARG${tag()}`, venti: `VARV${tag()}`, single: `VARS${tag()}`, six: `VAR6${tag()}`, mTall: `VARMT${tag()}`, mGrande: `VARMG${tag()}` }
let aiResponse: Record<string, unknown> = {}

const realFetch = globalThis.fetch
beforeAll(async () => {
  process.env.OPENROUTER_API_KEY = 'test-key'
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith('https://openrouter.ai/')) {
      const content = JSON.stringify({ overall_confidence: 0.8, reasoning: 'stub', ...aiResponse })
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
    }
    return realFetch(input, init)
  })

  ;[tenantA, tenantB] = await Promise.all([createTenantForTest('airvar-a'), createTenantForTest('airvar-b')])
  const insert = async (t: TestTenant, table: string, row: Record<string, unknown>) => {
    const { data, error } = await db.from(table).insert({ tenant_id: t.id, ...row }).select('id').single()
    if (error || !data) throw new Error(`${table}: ${error?.message}`)
    return data.id as string
  }
  const item = (t: TestTenant, name: string, unit: string, stock: number, type = 'ingredient') =>
    insert(t, 'inventory_items', { square_item_id: `manual-${tag()}`, item_name: name, unit_type: unit, current_stock: stock, unit_cost: 1, item_type: type })

  ids.milk = await item(tenantA, 'Whole milk', 'gallon', 10)
  ids.beans = await item(tenantA, 'Espresso beans', 'lb', 20)
  ids.cupG = await item(tenantA, 'Grande cup', 'each', 100, 'supply')
  ids.cupV = await item(tenantA, 'Venti cup', 'each', 100, 'supply')
  ids.cupT = await item(tenantA, 'Tall cup', 'each', 100, 'supply')
  ids.alfajor = await item(tenantA, 'Alfajor', 'each', 60)
  for (const name of ['Sugar', 'Vanilla syrup']) await item(tenantA, name, 'oz', 10)

  ids.latte = await insert(tenantA, 'cogs_products', { square_item_id: `ITEMLATTE${tag()}`, name: 'Latte' })
  ids.tall = await insert(tenantA, 'cogs_sellables', { square_variation_id: VAR.tall, product_id: ids.latte, name: 'Tall' })
  ids.grande = await insert(tenantA, 'cogs_sellables', { square_variation_id: VAR.grande, product_id: ids.latte, name: 'Grande' })
  ids.venti = await insert(tenantA, 'cogs_sellables', { square_variation_id: VAR.venti, product_id: ids.latte, name: 'Venti' })
  ids.alfProduct = await insert(tenantA, 'cogs_products', { square_item_id: `ITEMALF${tag()}`, name: 'Alfajores' })
  ids.single = await insert(tenantA, 'cogs_sellables', { square_variation_id: VAR.single, product_id: ids.alfProduct, name: 'Single' })
  ids.six = await insert(tenantA, 'cogs_sellables', { square_variation_id: VAR.six, product_id: ids.alfProduct, name: '6 pack' })
  ids.mocha = await insert(tenantA, 'cogs_products', { square_item_id: `ITEMMOCHA${tag()}`, name: 'Mocha' })
  ids.mTall = await insert(tenantA, 'cogs_sellables', { square_variation_id: VAR.mTall, product_id: ids.mocha, name: 'Tall' })
  ids.mGrande = await insert(tenantA, 'cogs_sellables', { square_variation_id: VAR.mGrande, product_id: ids.mocha, name: 'Grande' })
  // A hand-entered override on Mocha Tall, in effect since yesterday.
  ids.manualOverride = await insert(tenantA, 'cogs_sellable_recipe_overrides', {
    sellable_id: ids.mTall, version: 1, effective_from: new Date(Date.now() - 86_400_000).toISOString(), notes: 'Entered by hand',
  })

  ids.bItem = await item(tenantB, 'B milk', 'gallon', 10)
  const bProduct = await insert(tenantB, 'cogs_products', { square_item_id: `ITEMB${tag()}`, name: 'B latte' })
  ids.bSellable = await insert(tenantB, 'cogs_sellables', { square_variation_id: `VARB${tag()}`, product_id: bProduct, name: 'B grande' })
}, 90_000)

afterAll(async () => {
  vi.unstubAllGlobals()
  await cleanupTenant(tenantA)
  await cleanupTenant(tenantB)
}, 60_000)

const req = (t: TestTenant, url: string, body?: unknown) => buildAuthedRequest({ tenant: t, method: 'POST', url, body })
const generate = async (t: TestTenant, productId: string) => {
  const res = await generatePOST(req(t, '/api/admin/cogs/recipes/generate', { product_ids: [productId], force: true }))
  expect(res.status).toBe(200)
  return (await res.json()).data[0] as { id: string; variation_changes: { base_sellable_id: string; variations: Array<{ sellable_id: string; ops: unknown[] }>; notes: string[] } }
}
const approve = (t: TestTenant, id: string, body: unknown = {}) =>
  approvePOST(req(t, `/api/admin/cogs/recipes/${id}/approve`, body), { params: Promise.resolve({ id }) })
const stock = async (id: string) => Number((await db.from('inventory_items').select('current_stock').eq('id', id).single()).data?.current_stock)
async function sell(variations: string[]) {
  const { data: run } = await db.from('inventory_sales_sync_runs').insert({ tenant_id: tenantA.id, status: 'pending' }).select('id').single()
  await processSalesOrders(db, tenantA.id, [{
    id: `itest-airvar-${tag()}`, location_id: 'L-TEST', created_at: new Date(Date.now() + 1000).toISOString(),
    line_items: variations.map((v, i) => ({ uid: `u${i}`, catalog_object_id: v, variation_id: v, name: v, quantity: '1' })),
  }], { syncRunId: run!.id })
}

describe('AI per-variation recipe changes (MOK-261)', () => {
  it('drafts a Grande base recipe plus Tall and Venti changes, leaving out a made-up item with a note', async () => {
    aiResponse = {
      estimates: [
        { inventory_item_id: ids.milk, quantity: 12, unit: 'oz', confidence: 0.9 },
        { inventory_item_id: ids.beans, quantity: 18, unit: 'g', confidence: 0.9 },
        { inventory_item_id: ids.cupG, quantity: 1, unit: 'each', confidence: 0.9 },
      ],
      base_variation_id: ids.grande,
      variations: [{
        variation_id: ids.tall,
        changes: [
          { op: 'replace', target_inventory_item_id: ids.cupG, new_inventory_item_id: ids.cupT },
          { op: 'multiplier', target_inventory_item_id: ids.milk, multiplier: 0.75 },
        ],
      }, {
        variation_id: ids.venti,
        changes: [
          { op: 'replace', target_inventory_item_id: ids.cupG, new_inventory_item_id: ids.cupV },
          { op: 'multiplier', target_inventory_item_id: ids.milk, multiplier: 1.25 },
          { op: 'add', new_inventory_item_id: ids.beans, quantity: 9, unit: 'g' },
          { op: 'add', new_inventory_item_id: crypto.randomUUID(), quantity: 1, unit: 'each' },
        ],
      }],
    }
    const draft = await generate(tenantA, ids.latte)
    expect(draft.variation_changes.base_sellable_id).toBe(ids.grande)
    expect(draft.variation_changes.variations.map(v => v.sellable_id)).toEqual([ids.tall, ids.venti])
    expect(draft.variation_changes.variations[1].ops).toHaveLength(3)
    expect(draft.variation_changes.notes).toHaveLength(1)
    ids.latteDraft = draft.id
  })

  it('approving writes Tall and Venti overrides; each size deducts its own cup and milk, Grande the base', async () => {
    const res = await approve(tenantA, ids.latteDraft)
    expect(res.status).toBe(200)
    expect((await res.json()).variations_written).toBe(2)

    const { data: overrides } = await db.from('cogs_sellable_recipe_overrides').select('id, tenant_id').eq('sellable_id', ids.venti)
    expect(overrides).toHaveLength(1)
    expect(overrides![0].tenant_id).toBe(tenantA.id)

    await sell([VAR.tall, VAR.grande, VAR.venti])
    expect(await stock(ids.cupT)).toBe(99)
    expect(await stock(ids.cupG)).toBe(99)
    expect(await stock(ids.cupV)).toBe(99)
    expect(await stock(ids.milk)).toBeCloseTo(10 - (9 + 12 + 15) / 128, 3)
    expect(await stock(ids.beans)).toBeCloseTo(20 - (18 + 18 + 27) / 453.59237, 3)
  })

  it('a 6-pack deducts six times the single', async () => {
    aiResponse = {
      estimates: [{ inventory_item_id: ids.alfajor, quantity: 1, unit: 'each', confidence: 0.9 }],
      base_variation_id: ids.single,
      variations: [{ variation_id: ids.six, changes: [{ op: 'multiplier', target_inventory_item_id: null, multiplier: 6 }] }],
    }
    const draft = await generate(tenantA, ids.alfProduct)
    expect((await approve(tenantA, draft.id)).status).toBe(200)
    await sell([VAR.six])
    expect(await stock(ids.alfajor)).toBe(54)
  })

  it('keeps a hand-entered override by default', async () => {
    aiResponse = {
      estimates: [{ inventory_item_id: ids.milk, quantity: 12, unit: 'oz', confidence: 0.9 }],
      base_variation_id: ids.mGrande,
      variations: [{ variation_id: ids.mTall, changes: [{ op: 'multiplier', target_inventory_item_id: ids.milk, multiplier: 0.75 }] }],
    }
    const draft = await generate(tenantA, ids.mocha)
    const res = await approve(tenantA, draft.id)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.variations_written).toBe(0)
    expect(json.manual_overrides_kept).toEqual([ids.mTall])
    const { data: overrides } = await db.from('cogs_sellable_recipe_overrides').select('id, effective_to').eq('sellable_id', ids.mTall)
    expect(overrides).toEqual([{ id: ids.manualOverride, effective_to: null }])
  })

  it("refuses another tenant's sellable or item, then replaces the hand-entered override when asked", async () => {
    const draft = await generate(tenantA, ids.mocha)
    const lines = { approved_ingredients: [{ inventory_item_id: ids.milk, qty: 12, unit: 'oz' }] }

    const bad = await approve(tenantA, draft.id, {
      ...lines,
      variations: [
        { sellable_id: ids.bSellable, ops: [{ op_type: 'multiplier', multiplier: 2 }] },
        { sellable_id: ids.mTall, ops: [{ op_type: 'add', new_inventory_item_id: ids.bItem, qty: 1, unit: 'oz' }] },
      ],
    })
    expect(bad.status).toBe(422)
    expect((await bad.json()).details).toHaveLength(2)
    const { count: bOverrides } = await db.from('cogs_sellable_recipe_overrides').select('*', { count: 'exact', head: true }).eq('tenant_id', tenantB.id)
    expect(bOverrides).toBe(0)

    const good = await approve(tenantA, draft.id, {
      ...lines,
      variations: [{ sellable_id: ids.mTall, ops: [{ op_type: 'multiplier', target_inventory_item_id: ids.milk, multiplier: 0.75 }], replace_manual: true }],
    })
    expect(good.status).toBe(200)
    expect((await good.json()).variations_written).toBe(1)
    const { data: overrides } = await db.from('cogs_sellable_recipe_overrides').select('id, version, effective_to').eq('sellable_id', ids.mTall).order('version')
    expect(overrides).toHaveLength(2)
    expect(overrides![0].effective_to).not.toBeNull()
    expect(overrides![1]).toMatchObject({ version: 2, effective_to: null })
  })

  it("tenant B can't approve tenant A's draft", async () => {
    const draft = await generate(tenantA, ids.latte)
    expect((await approve(tenantB, draft.id)).status).toBe(404)
  })

  it('the review queue lists every size, including one the AI left out', async () => {
    aiResponse = {
      estimates: [{ inventory_item_id: ids.milk, quantity: 12, unit: 'oz', confidence: 0.9 }],
      base_variation_id: ids.grande,
      variations: [{ variation_id: ids.venti, changes: [{ op: 'multiplier', target_inventory_item_id: ids.milk, multiplier: 1.25 }] }],
    }
    const draft = await generate(tenantA, ids.latte)
    const res = await listGET(buildAuthedRequest({ tenant: tenantA, method: 'GET', url: '/api/admin/cogs/recipes' }))
    const body = await res.json()
    const card = body.estimates.find((e: { id: string }) => e.id === draft.id)
    expect(card.base_variation_name).toBe('Grande')
    expect(card.variations.map((v: { name: string; ops: unknown[] }) => [v.name, v.ops.length])).toEqual([['Tall', 0], ['Venti', 1]])
  })
})
