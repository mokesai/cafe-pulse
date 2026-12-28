/**
 * MOK-246 (D5): Phase D across tenants.
 *
 * - Recipe, override and catalog routes refuse ids that belong to another tenant (400, nothing
 *   written), and the database trigger refuses them even from the service role.
 * - Size + modifier depletion: tenants A and B share Square variation and modifier ids but have
 *   different recipes. A's sale deducts A's size recipe and A's modifier recipe only, once.
 * - Pack pair: a recipe line on a pack row deducts from its single row.
 * - Audit lines carry tenant_id, actor_id and action.
 */
import crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import * as productRecipes from '@/app/api/admin/cogs/product-recipes/route'
import * as productRecipe from '@/app/api/admin/cogs/product-recipes/[id]/route'
import * as modifierRecipes from '@/app/api/admin/cogs/modifier-option-recipes/route'
import * as overrides from '@/app/api/admin/cogs/sellable-overrides/route'
import * as sellables from '@/app/api/admin/cogs/sellables/route'
import { processSalesOrders, type SquareOrder } from '@/lib/square/sales-sync'
import { buildAuthedRequest, cleanupTenant, createTenantForTest, getServiceClient, type TestTenant } from './helpers/tenant'

const hex = () => crypto.randomBytes(5).toString('hex').toUpperCase()
const VAR_12 = `VARLAT12${hex()}`
const VAR_16 = `VARLAT16${hex()}`
const MOD_OAT = `MODOAT${hex()}`
const VAR_CROISSANT = `VARCRO${hex()}`

type Seed = {
  milk: string; oat: string; cup12: string; cup16: string; croissantSingle: string; croissantPack: string
  product: string; sellable12: string; recipe16: string; modOption: string
}

const db = getServiceClient()
let A: TestTenant
let B: TestTenant
let sA: Seed
let sB: Seed

async function seed(t: TestTenant, mult: number): Promise<Seed> {
  const ins = async (table: string, row: Record<string, unknown>) => {
    const { data, error } = await db.from(table).insert({ tenant_id: t.id, ...row }).select('id').single()
    if (error || !data) throw new Error(`seed ${table}: ${error?.message}`)
    return data.id as string
  }
  const item = (name: string, unit: string, extra: Record<string, unknown> = {}) =>
    ins('inventory_items', {
      square_item_id: `manual-${name}-${t.slug}`, item_name: name, unit_type: unit, current_stock: 1000,
      unit_cost: 0.05, item_type: 'ingredient', ...extra,
    })

  const milk = await item('Whole milk', 'oz')
  const oat = await item('Oat milk', 'oz')
  const cup12 = await item('12oz cup', 'each', { item_type: 'supply', auto_decrement: false })
  const cup16 = await item('16oz cup', 'each', { item_type: 'supply', auto_decrement: false })
  const croItem = `ITEMCRO${t.slug}`
  const croissantSingle = await ins('inventory_items', {
    square_item_id: croItem, square_variation_id: `CROSINGLE${t.slug}`, item_name: 'Croissant', unit_type: 'each',
    current_stock: 100, unit_cost: 1.5, pack_size: 1, item_type: 'ingredient',
  })
  const croissantPack = await ins('inventory_items', {
    square_item_id: croItem, square_variation_id: `CROSINGLE${t.slug}`, item_name: 'Croissant 4pk', unit_type: 'each',
    current_stock: 0, unit_cost: 1.5, pack_size: 4, item_type: 'ingredient',
  })

  const product = await ins('cogs_products', { square_item_id: `ITEMLATTE${t.slug}`, name: 'Latte' })
  const sellable12 = await ins('cogs_sellables', { square_variation_id: VAR_12, product_id: product, name: 'Latte 12oz' })
  const sellable16 = await ins('cogs_sellables', { square_variation_id: VAR_16, product_id: product, name: 'Latte 16oz' })

  // Base recipe: 10oz milk (× mult) and a 12oz cup.
  const recipe = await ins('cogs_product_recipes', { product_id: product, effective_from: '2026-01-01T00:00:00Z', yield_qty: 1, yield_unit: 'each' })
  await ins('cogs_product_recipe_lines', { recipe_id: recipe, inventory_item_id: milk, qty: 10 * mult, unit: 'oz', loss_pct: 0 })
  await ins('cogs_product_recipe_lines', { recipe_id: recipe, inventory_item_id: cup12, qty: 1, unit: 'each', loss_pct: 0 })

  // 16oz size override: milk × 1.5, 12oz cup → 16oz cup.
  const ov = await ins('cogs_sellable_recipe_overrides', { sellable_id: sellable16, effective_from: '2026-01-01T00:00:00Z' })
  await ins('cogs_sellable_recipe_override_ops', { override_id: ov, op_type: 'multiplier', target_inventory_item_id: milk, multiplier: 1.5 })
  await ins('cogs_sellable_recipe_override_ops', { override_id: ov, op_type: 'replace', target_inventory_item_id: cup12, new_inventory_item_id: cup16 })

  // Oat-milk modifier: 2oz oat milk (× mult).
  const set = await ins('cogs_modifier_sets', { square_modifier_list_id: `MODLIST${t.slug}`, name: 'Milk' })
  const modOption = await ins('cogs_modifier_options', { modifier_set_id: set, square_modifier_id: MOD_OAT, name: 'Oat milk' })
  const modRecipe = await ins('cogs_modifier_option_recipes', { modifier_option_id: modOption, effective_from: '2026-01-01T00:00:00Z' })
  await ins('cogs_modifier_option_recipe_lines', { recipe_id: modRecipe, inventory_item_id: oat, qty: 2 * mult, unit: 'oz', loss_pct: 0 })

  // A croissant sold as a recipe whose line points at the 4-pack row.
  const croProduct = await ins('cogs_products', { square_item_id: `ITEMCROSOLD${t.slug}`, name: 'Warm croissant' })
  await ins('cogs_sellables', { square_variation_id: VAR_CROISSANT, product_id: croProduct, name: 'Warm croissant' })
  const croRecipe = await ins('cogs_product_recipes', { product_id: croProduct, effective_from: '2026-01-01T00:00:00Z', yield_qty: 1, yield_unit: 'each' })
  await ins('cogs_product_recipe_lines', { recipe_id: croRecipe, inventory_item_id: croissantPack, qty: 1, unit: 'each', loss_pct: 0 })

  return { milk, oat, cup12, cup16, croissantSingle, croissantPack, product, sellable12, recipe16: recipe, modOption }
}

const stock = async (id: string) =>
  Number((await db.from('inventory_items').select('current_stock').eq('id', id).single()).data?.current_stock)

async function syncRun(t: TestTenant) {
  const { data, error } = await db.from('inventory_sales_sync_runs').insert({ tenant_id: t.id, status: 'pending' }).select('id').single()
  if (error || !data) throw new Error(`sync run: ${error?.message}`)
  return data.id as string
}

function order(variation: string, mods: string[] = []): SquareOrder {
  return {
    id: `itest-d5-${hex()}`,
    location_id: 'L-TEST',
    created_at: '2026-12-01T15:00:00Z',
    line_items: [{
      uid: 'uid-0', catalog_object_id: variation, variation_id: variation, name: 'Item', quantity: '1',
      modifiers: mods.map((m, i) => ({ uid: `m-${i}`, catalog_object_id: m, name: 'Oat milk', quantity: '1' })),
    }],
  }
}

beforeAll(async () => {
  ;[A, B] = await Promise.all([createTenantForTest('d5a'), createTenantForTest('d5b')])
  sA = await seed(A, 1)
  sB = await seed(B, 3)
})

afterAll(async () => {
  await cleanupTenant(A)
  await cleanupTenant(B)
})

describe('references to another tenant (MOK-246)', () => {
  const post = (handler: unknown, url: string, body: unknown) =>
    (handler as (r: ReturnType<typeof buildAuthedRequest>) => Promise<Response>)(buildAuthedRequest({ tenant: A, method: 'POST', url, body }))

  const countRecipes = async (t: TestTenant) =>
    (await db.from('cogs_product_recipes').select('*', { count: 'exact', head: true }).eq('tenant_id', t.id)).count

  it("refuses a recipe that uses B's inventory item, writing nothing", async () => {
    const before = await countRecipes(A)
    const res = await post(productRecipes.POST, '/api/admin/cogs/product-recipes', {
      product_id: sA.product, effective_from: '2026-12-01T00:00:00Z',
      lines: [{ inventory_item_id: sB.milk, qty: 5, unit: 'oz' }],
    })
    expect(res.status).toBe(400)
    expect((await res.json()).unknown_ids).toEqual({ inventory_items: [sB.milk] })
    expect(await countRecipes(A)).toBe(before)
  })

  it("refuses a recipe on B's product", async () => {
    const res = await post(productRecipes.POST, '/api/admin/cogs/product-recipes', {
      product_id: sB.product, effective_from: '2026-12-01T00:00:00Z',
      lines: [{ inventory_item_id: sA.milk, qty: 5, unit: 'oz' }],
    })
    expect(res.status).toBe(400)
  })

  it("refuses to edit A's recipe onto B's item", async () => {
    const res = await (productRecipe.PUT as unknown as (r: unknown, c: unknown) => Promise<Response>)(
      buildAuthedRequest({
        tenant: A, method: 'PUT', url: `/api/admin/cogs/product-recipes/${sA.recipe16}`,
        body: { effective_from: '2026-01-01T00:00:00Z', lines: [{ inventory_item_id: sB.oat, qty: 1, unit: 'oz' }] },
      }),
      { params: Promise.resolve({ id: sA.recipe16 }) },
    )
    expect(res.status).toBe(400)
    const { data: lines } = await db.from('cogs_product_recipe_lines').select('inventory_item_id').eq('recipe_id', sA.recipe16)
    expect(lines?.map(l => l.inventory_item_id).sort()).toEqual([sA.milk, sA.cup12].sort())
  })

  it("refuses a modifier recipe on B's modifier option", async () => {
    const res = await post(modifierRecipes.POST, '/api/admin/cogs/modifier-option-recipes', {
      modifier_option_id: sB.modOption, effective_from: '2026-12-01T00:00:00Z',
      lines: [{ inventory_item_id: sA.oat, qty: 1, unit: 'oz' }],
    })
    expect(res.status).toBe(400)
  })

  it("refuses an override on B's sellable, or one that swaps in B's item", async () => {
    const onB = await post(overrides.POST, '/api/admin/cogs/sellable-overrides', {
      sellable_id: sB.sellable12, effective_from: '2026-12-01T00:00:00Z',
      ops: [{ op_type: 'multiplier', target_inventory_item_id: sA.milk, multiplier: 2 }],
    })
    expect(onB.status).toBe(400)
    const swapIn = await post(overrides.POST, '/api/admin/cogs/sellable-overrides', {
      sellable_id: sA.sellable12, effective_from: '2026-12-01T00:00:00Z',
      ops: [{ op_type: 'replace', target_inventory_item_id: sA.cup12, new_inventory_item_id: sB.cup16 }],
    })
    expect(swapIn.status).toBe(400)
  })

  it("refuses a sellable under B's product", async () => {
    const res = await post(sellables.POST, '/api/admin/cogs/sellables', {
      square_variation_id: `VARX${hex()}`, product_id: sB.product, name: 'Sneaky',
    })
    expect(res.status).toBe(400)
  })

  it('the database refuses a cross-tenant line even from the service role', async () => {
    const { error } = await db.from('cogs_product_recipe_lines').insert({
      tenant_id: A.id, recipe_id: sA.recipe16, inventory_item_id: sB.milk, qty: 1, unit: 'oz', loss_pct: 0,
    })
    expect(error?.message).toMatch(/cross_tenant_reference/)
    const { error: moveErr } = await db.from('cogs_product_recipe_lines')
      .update({ inventory_item_id: sB.milk }).eq('recipe_id', sA.recipe16).eq('inventory_item_id', sA.milk)
    expect(moveErr?.message).toMatch(/cross_tenant_reference/)
  })
})

describe('size and modifier depletion per tenant (MOK-246)', () => {
  it("A's 16oz oat latte deducts A's size and modifier recipes only, once", async () => {
    const before = {
      aMilk: await stock(sA.milk), aOat: await stock(sA.oat), aCup12: await stock(sA.cup12), aCup16: await stock(sA.cup16),
      b: await Promise.all([sB.milk, sB.oat, sB.cup12, sB.cup16].map(stock)),
    }
    const sale = order(VAR_16, [MOD_OAT])
    const logs: string[] = []
    const spy = vi.spyOn(console, 'info').mockImplementation((m: unknown) => { logs.push(String(m)) })
    try {
      await processSalesOrders(db, A.id, [sale], { syncRunId: await syncRun(A), actorId: A.adminUserId })
    } finally {
      spy.mockRestore()
    }

    expect(await stock(sA.milk)).toBe(before.aMilk - 15) // 10oz × 1.5
    expect(await stock(sA.oat)).toBe(before.aOat - 2)
    expect(await stock(sA.cup16)).toBe(before.aCup16 - 1)
    expect(await stock(sA.cup12)).toBe(before.aCup12)
    expect(await Promise.all([sB.milk, sB.oat, sB.cup12, sB.cup16].map(stock))).toEqual(before.b)

    const audit = logs.map(l => { try { return JSON.parse(l) } catch { return null } })
      .find(l => l?.action === 'inventory.recipe_depletion')
    expect(audit).toMatchObject({ tag: 'audit', tenant_id: A.id, actor_id: A.adminUserId, source: 'manual', movements_applied: 3 })

    // Movements are traceable to the sale line.
    const { data: moves } = await db.from('stock_movements')
      .select('tenant_id, movement_type, sales_transaction_item_id')
      .eq('tenant_id', A.id).eq('movement_type', 'sale')
    expect(moves?.length).toBe(3)
    expect(new Set(moves?.map(m => m.sales_transaction_item_id)).size).toBe(1)

    // Replaying the same order changes nothing.
    await processSalesOrders(db, A.id, [sale], { syncRunId: await syncRun(A) })
    expect(await stock(sA.milk)).toBe(before.aMilk - 15)
    expect(await stock(sA.oat)).toBe(before.aOat - 2)
  })

  it("B's identical sale uses B's own quantities", async () => {
    const milk = await stock(sB.milk)
    const oat = await stock(sB.oat)
    await processSalesOrders(db, B.id, [order(VAR_16, [MOD_OAT])], { syncRunId: await syncRun(B) })
    expect(await stock(sB.milk)).toBe(milk - 45) // 30oz × 1.5
    expect(await stock(sB.oat)).toBe(oat - 6)
  })
})

describe('pack pair through depletion (MOK-246)', () => {
  it('a recipe line on the 4-pack row deducts one piece from the single row', async () => {
    const single = await stock(sA.croissantSingle)
    const pack = await stock(sA.croissantPack)
    await processSalesOrders(db, A.id, [order(VAR_CROISSANT)], { syncRunId: await syncRun(A) })
    expect(await stock(sA.croissantSingle)).toBe(single - 1)
    expect(await stock(sA.croissantPack)).toBe(pack)
  })
})

describe('audit lines for COGS writes (MOK-246)', () => {
  it('creating a recipe logs tenant, actor and action', async () => {
    const logs: string[] = []
    const spy = vi.spyOn(console, 'info').mockImplementation((m: unknown) => { logs.push(String(m)) })
    try {
      const res = await (productRecipes.POST as unknown as (r: unknown) => Promise<Response>)(buildAuthedRequest({
        tenant: A, method: 'POST', url: '/api/admin/cogs/product-recipes',
        body: { product_id: sA.product, effective_from: '2027-01-01T00:00:00Z', lines: [{ inventory_item_id: sA.milk, qty: 8, unit: 'oz' }] },
      }))
      expect(res.status).toBe(200)
    } finally {
      spy.mockRestore()
    }
    const audit = logs.map(l => { try { return JSON.parse(l) } catch { return null } })
      .find(l => l?.action === 'cogs.product_recipe.create')
    expect(audit).toMatchObject({ tag: 'audit', tenant_id: A.id, actor_id: A.adminUserId, product_id: sA.product, line_count: 1 })
  })
})
