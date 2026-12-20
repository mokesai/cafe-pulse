/**
 * MOK-179 — a prepared item sold through Square deducts its approved recipe ingredients.
 *
 * - A latte sale writes one 'sale' stock movement per ingredient, tied to the sale line.
 * - Running the same depletion again changes nothing (idempotent on sale line + ingredient).
 * - Tenant B's identical recipe and stock are untouched by tenant A's sale.
 * - A sellable without a recipe is recorded and flagged, and deducts nothing.
 */
import crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { processSalesOrders, type SquareOrder } from '@/lib/square/sales-sync'
import { cleanupTenant, createTenantForTest, getServiceClient, type TestTenant } from './helpers/tenant'

type Seeded = { milkId: string; cupId: string }

let tenantA: TestTenant
let tenantB: TestTenant
let seededA: Seeded
let seededB: Seeded

const LATTE_VAR = `VARLATTE${crypto.randomBytes(5).toString('hex').toUpperCase()}`
const MUFFIN_VAR = `VARMUFFIN${crypto.randomBytes(5).toString('hex').toUpperCase()}`

async function seedTenant(t: TestTenant): Promise<Seeded> {
  const db = getServiceClient()
  const insert = async (table: string, row: Record<string, unknown>) => {
    const { data, error } = await db.from(table).insert({ tenant_id: t.id, ...row }).select('id').single()
    if (error || !data) throw new Error(`seed ${table}: ${error?.message}`)
    return data.id as string
  }

  const milkId = await insert('inventory_items', {
    square_item_id: `manual-milk-${t.slug}`, item_name: 'Whole milk', unit_type: 'oz',
    current_stock: 100, unit_cost: 0.05, item_type: 'ingredient',
  })
  const cupId = await insert('inventory_items', {
    square_item_id: `manual-cup-${t.slug}`, item_name: '12oz cup', unit_type: 'each',
    current_stock: 50, unit_cost: 0.1, item_type: 'supply', auto_decrement: false,
  })

  const latteProduct = await insert('cogs_products', { square_item_id: `ITEMLATTE${t.slug}`, name: 'Latte' })
  await insert('cogs_sellables', { square_variation_id: LATTE_VAR, product_id: latteProduct, name: 'Latte 12oz' })
  const muffinProduct = await insert('cogs_products', { square_item_id: `ITEMMUFFIN${t.slug}`, name: 'Muffin' })
  await insert('cogs_sellables', { square_variation_id: MUFFIN_VAR, product_id: muffinProduct, name: 'Muffin' })

  const recipeId = await insert('cogs_product_recipes', {
    product_id: latteProduct, effective_from: '2026-01-01T00:00:00Z', yield_qty: 1, yield_unit: 'each',
  })
  await insert('cogs_product_recipe_lines', { recipe_id: recipeId, inventory_item_id: milkId, qty: 10, unit: 'oz', loss_pct: 0 })
  await insert('cogs_product_recipe_lines', { recipe_id: recipeId, inventory_item_id: cupId, qty: 1, unit: 'each', loss_pct: 0 })

  return { milkId, cupId }
}

async function newSyncRun(t: TestTenant) {
  const { data, error } = await getServiceClient()
    .from('inventory_sales_sync_runs')
    .insert({ tenant_id: t.id, status: 'pending' })
    .select('id')
    .single()
  if (error || !data) throw new Error(`sync run: ${error?.message}`)
  return data.id as string
}

async function stockOf(id: string) {
  const { data } = await getServiceClient().from('inventory_items').select('current_stock').eq('id', id).single()
  return Number(data?.current_stock)
}

function order(lines: Array<{ variation: string; qty: string }>): SquareOrder {
  return {
    id: `itest-order-${crypto.randomBytes(8).toString('hex')}`,
    location_id: 'L-TEST',
    created_at: '2026-12-01T15:00:00Z',
    line_items: lines.map((l, i) => ({
      uid: `uid-${i}`,
      catalog_object_id: l.variation,
      variation_id: l.variation,
      name: l.variation.startsWith('VARLATTE') ? 'Latte' : 'Muffin',
      quantity: l.qty,
    })),
  }
}

beforeAll(async () => {
  ;[tenantA, tenantB] = await Promise.all([createTenantForTest('depla'), createTenantForTest('deplb')])
  ;[seededA, seededB] = await Promise.all([seedTenant(tenantA), seedTenant(tenantB)])
})

afterAll(async () => {
  await cleanupTenant(tenantA)
  await cleanupTenant(tenantB)
})

describe('recipe depletion on sale (MOK-179)', () => {
  let saleOrder: SquareOrder

  it('deducts each recipe ingredient once per sale line', async () => {
    saleOrder = order([{ variation: LATTE_VAR, qty: '2' }])
    const { metrics } = await processSalesOrders(getServiceClient(), tenantA.id, [saleOrder], {
      syncRunId: await newSyncRun(tenantA),
    })

    expect(metrics.recipeLines).toBe(2)
    expect(metrics.ingredientDepletions).toBe(2)
    expect(await stockOf(seededA.milkId)).toBe(80)
    expect(await stockOf(seededA.cupId)).toBe(48)

    const db = getServiceClient()
    const { data: lines } = await db
      .from('sales_transaction_items')
      .select('id, impact_type')
      .eq('tenant_id', tenantA.id)
    expect(lines?.map(l => l.impact_type)).toEqual(['recipe'])

    const { data: moves } = await db
      .from('stock_movements')
      .select('inventory_item_id, quantity_change, movement_type, sales_transaction_item_id, reference_id')
      .eq('tenant_id', tenantA.id)
    expect(moves).toHaveLength(2)
    for (const m of moves ?? []) {
      expect(m.movement_type).toBe('sale')
      expect(m.sales_transaction_item_id).toBe(lines?.[0].id)
      expect(m.reference_id).toBe(saleOrder.id)
    }
    expect(Number(moves?.find(m => m.inventory_item_id === seededA.milkId)?.quantity_change)).toBe(-20)
  })

  it('does not deduct twice when the same sale is synced or applied again', async () => {
    const db = getServiceClient()
    const again = await processSalesOrders(db, tenantA.id, [saleOrder], { syncRunId: await newSyncRun(tenantA) })
    expect(again.metrics.ordersProcessed).toBe(0)

    // Replaying the depletion itself (e.g. a retry after a crash) is a no-op too.
    const { data: line } = await db.from('sales_transaction_items').select('id').eq('tenant_id', tenantA.id).single()
    const { data: applied, error } = await db.rpc('apply_sale_depletions', {
      p_tenant_id: tenantA.id,
      p_movements: [{ sales_transaction_item_id: line?.id, inventory_item_id: seededA.milkId, quantity: 20 }],
    })
    expect(error).toBeNull()
    expect(applied).toBe(0)
    expect(await stockOf(seededA.milkId)).toBe(80)
  })

  it("leaves tenant B's stock alone, even when asked to deduct B's item for A", async () => {
    expect(await stockOf(seededB.milkId)).toBe(100)
    expect(await stockOf(seededB.cupId)).toBe(50)

    const db = getServiceClient()
    const { data: line } = await db.from('sales_transaction_items').select('id').eq('tenant_id', tenantA.id).single()
    const { data: applied } = await db.rpc('apply_sale_depletions', {
      p_tenant_id: tenantA.id,
      p_movements: [{ sales_transaction_item_id: line?.id, inventory_item_id: seededB.milkId, quantity: 5 }],
    })
    expect(applied).toBe(0)
    expect(await stockOf(seededB.milkId)).toBe(100)

    const { count } = await db.from('stock_movements').select('*', { count: 'exact', head: true }).eq('tenant_id', tenantB.id)
    expect(count).toBe(0)
  })

  it('flags a sellable with no recipe and deducts nothing', async () => {
    const { metrics } = await processSalesOrders(getServiceClient(), tenantA.id, [order([{ variation: MUFFIN_VAR, qty: '1' }])], {
      syncRunId: await newSyncRun(tenantA),
    })
    expect(metrics.noRecipeLines).toBe(1)
    expect(metrics.ingredientDepletions).toBe(0)

    const { data } = await getServiceClient()
      .from('sales_transaction_items')
      .select('impact_type, impact_reason, metadata')
      .eq('tenant_id', tenantA.id)
      .eq('name', 'Muffin')
      .single()
    expect(data?.impact_type).toBe('ignored')
    expect(data?.impact_reason).toBe('No approved recipe')
    expect((data?.metadata as Record<string, unknown>).no_recipe).toBe(true)
  })
})
