/**
 * MOK-184 — Square menu prices and margin warnings.
 *
 * POST /api/admin/cogs/catalog/sync-square stores variation prices under the caller's tenant
 * only, closing and reopening a row when a price changes. GET /api/admin/cogs/margins returns
 * only the caller's items, flags COGS% above the tenant target, and refuses staff.
 */
import crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/square/config', async () => {
  const actual = await vi.importActual<typeof import('@/lib/square/config')>('@/lib/square/config')
  return {
    ...actual,
    getTenantSquareConfig: vi.fn(async () => ({
      accessToken: 'test-access-token',
      applicationId: 'test-app',
      locationId: 'test-loc',
      environment: 'sandbox' as const,
    })),
  }
})

// The catalog each test wants Square to return.
let catalog: unknown[] = []
vi.mock('@/lib/square/fetch-client', async () => {
  const actual = await vi.importActual<typeof import('@/lib/square/fetch-client')>('@/lib/square/fetch-client')
  return { ...actual, listCatalogObjects: vi.fn(async () => ({ objects: catalog })) }
})

import { POST as syncPOST } from '@/app/api/admin/cogs/catalog/sync-square/route'
import { GET as marginsGET } from '@/app/api/admin/cogs/margins/route'
import { buildAuthedRequest, cleanupTenant, createTenantForTest, getServiceClient, type TestTenant } from './helpers/tenant'

const db = getServiceClient()
const DEFAULT_TENANT = '00000000-0000-0000-0000-000000000001'
const tag = crypto.randomBytes(4).toString('hex').toUpperCase()

const ITEM = `ITEM_LATTE_${tag}`
const VAR = `VAR_LATTE_${tag}`
const ITEM_TEA = `ITEM_TEA_${tag}`
const VAR_TEA = `VAR_TEA_${tag}`

function squareCatalog(lattePrice: number | null, teaPricing: 'FIXED_PRICING' | 'VARIABLE_PRICING' = 'FIXED_PRICING') {
  return [
    { type: 'ITEM', id: ITEM, item_data: { name: 'Margin Latte', product_type: 'FOOD_AND_BEV' } },
    {
      type: 'ITEM_VARIATION', id: VAR,
      item_variation_data: {
        item_id: ITEM, name: 'Regular', pricing_type: 'FIXED_PRICING',
        ...(lattePrice === null ? {} : { price_money: { amount: lattePrice, currency: 'USD' } }),
      },
    },
    { type: 'ITEM', id: ITEM_TEA, item_data: { name: 'Margin Tea', product_type: 'FOOD_AND_BEV' } },
    {
      type: 'ITEM_VARIATION', id: VAR_TEA,
      item_variation_data: { item_id: ITEM_TEA, name: 'Regular', pricing_type: teaPricing, price_money: { amount: 300, currency: 'USD' } },
    },
  ]
}

let tenantA: TestTenant
let tenantB: TestTenant

const sync = (t: TestTenant) =>
  syncPOST(buildAuthedRequest({ tenant: t, method: 'POST', url: '/api/admin/cogs/catalog/sync-square' }))
const margins = (t: TestTenant) =>
  marginsGET(buildAuthedRequest({ tenant: t, method: 'GET', url: '/api/admin/cogs/margins' }))

async function sellableId(t: TestTenant, variation: string) {
  const { data } = await db.from('cogs_sellables').select('id').eq('tenant_id', t.id).eq('square_variation_id', variation).single()
  return data!.id as string
}

async function prices(tenantId: string, sellable?: string) {
  let q = db.from('cogs_sellable_prices').select('id, sellable_id, price_cents, effective_to').eq('tenant_id', tenantId)
  if (sellable) q = q.eq('sellable_id', sellable)
  const { data } = await q.order('effective_from')
  return data ?? []
}

beforeAll(async () => {
  ;[tenantA, tenantB] = await Promise.all([createTenantForTest('margin-a'), createTenantForTest('margin-b')])
  await db.from('tenants').update({ target_cogs_percentage_pct: 30 }).eq('id', tenantA.id)
}, 60_000)

afterAll(async () => {
  await cleanupTenant(tenantA)
  await cleanupTenant(tenantB)
}, 60_000)

describe('catalog sync stores menu prices (MOK-184)', () => {
  it("stores prices under the caller's tenant only", async () => {
    catalog = squareCatalog(500)
    const res = await sync(tenantA)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.prices).toMatchObject({ changed: 2, closed: 0 })

    const latte = await sellableId(tenantA, VAR)
    const rows = await prices(tenantA.id, latte)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ price_cents: 500, effective_to: null })

    expect(await prices(tenantB.id)).toHaveLength(0)
    const { data: leaked } = await db.from('cogs_sellables').select('id').eq('tenant_id', DEFAULT_TENANT).eq('square_variation_id', VAR)
    expect(leaked ?? []).toHaveLength(0)
  })

  it('keeps an unchanged price and dates a change', async () => {
    catalog = squareCatalog(500)
    expect((await (await sync(tenantA)).json()).prices).toMatchObject({ changed: 0, unchanged: 2 })

    catalog = squareCatalog(550)
    expect((await (await sync(tenantA)).json()).prices).toMatchObject({ changed: 1, closed: 1 })

    const rows = await prices(tenantA.id, await sellableId(tenantA, VAR))
    expect(rows).toHaveLength(2)
    expect(rows[0].price_cents).toBe(500)
    expect(rows[0].effective_to).not.toBeNull()
    expect(rows[1]).toMatchObject({ price_cents: 550, effective_to: null })
  })

  it('closes the price when Square switches to variable pricing', async () => {
    catalog = squareCatalog(550, 'VARIABLE_PRICING')
    expect((await (await sync(tenantA)).json()).prices).toMatchObject({ closed: 1, withoutPrice: 1 })
    const open = (await prices(tenantA.id, await sellableId(tenantA, VAR_TEA))).filter(r => r.effective_to === null)
    expect(open).toHaveLength(0)
  })

  it("does not touch another tenant's prices when it syncs the same catalog", async () => {
    catalog = squareCatalog(700)
    expect((await sync(tenantB)).status).toBe(200)
    const aLatte = (await prices(tenantA.id, await sellableId(tenantA, VAR))).filter(r => r.effective_to === null)
    expect(aLatte[0].price_cents).toBe(550)
    const bLatte = (await prices(tenantB.id, await sellableId(tenantB, VAR))).filter(r => r.effective_to === null)
    expect(bLatte[0].price_cents).toBe(700)
  })
})

describe('GET /api/admin/cogs/margins (MOK-184)', () => {
  beforeAll(async () => {
    // Tenant A's latte: 10 oz milk at $0.20/oz = $2.00 on a $5.50 price → 36.4% COGS, above 30%.
    const { data: product } = await db.from('cogs_products').select('id').eq('tenant_id', tenantA.id).eq('square_item_id', ITEM).single()
    const { data: milk, error: milkErr } = await db.from('inventory_items').insert({
      tenant_id: tenantA.id, item_name: `Margin milk ${tag}`, unit_type: 'oz', unit_cost: 0.2, current_stock: 100,
      square_item_id: `INV_MILK_${tag}`,
    }).select('id').single()
    if (milkErr) throw new Error(milkErr.message)
    const { data: recipe, error: recipeErr } = await db.from('cogs_product_recipes').insert({
      tenant_id: tenantA.id, product_id: product!.id, effective_from: '2026-01-01T00:00:00Z', yield_qty: 1, yield_unit: 'each',
    }).select('id').single()
    if (recipeErr) throw new Error(recipeErr.message)
    const { error: lineErr } = await db.from('cogs_product_recipe_lines').insert({
      tenant_id: tenantA.id, recipe_id: recipe!.id, inventory_item_id: milk!.id, qty: 10, unit: 'oz', loss_pct: 0,
    })
    if (lineErr) throw new Error(lineErr.message)
  }, 60_000)

  it('flags the item above target and returns only its own items', async () => {
    const res = await margins(tenantA)
    expect(res.status).toBe(200)
    const { data } = await res.json()
    expect(data.targetPct).toBe(30)

    const latte = data.rows.find((r: { name: string }) => r.name === 'Margin Latte')
    expect(latte).toMatchObject({ status: 'above_target', price: 5.5, recipe_cost: 2, cogs_pct: 36.4, cost_basis: 'recipe' })
    expect(data.summary.above_target).toBe(1)

    const tea = data.rows.find((r: { name: string }) => r.name === 'Margin Tea')
    expect(tea.status).toBe('no_recipe')

    const aIds = new Set(data.rows.map((r: { sellable_id: string }) => r.sellable_id))
    expect(aIds.has(await sellableId(tenantB, VAR))).toBe(false)
  })

  it("does not show tenant A's recipe cost to tenant B", async () => {
    const { data } = await (await margins(tenantB)).json()
    const latte = data.rows.find((r: { name: string }) => r.name === 'Margin Latte')
    expect(latte).toMatchObject({ status: 'no_recipe', price: 7 })
  })

  it('refuses staff', async () => {
    const setRole = (role: string) =>
      db.from('tenant_memberships').update({ role }).eq('tenant_id', tenantA.id).eq('user_id', tenantA.adminUserId)
    await setRole('staff')
    try {
      expect((await margins(tenantA)).status).toBe(403)
    } finally {
      await setRole('admin')
    }
  })
})
