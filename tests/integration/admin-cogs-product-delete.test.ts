/**
 * MOK-262 — DELETE /api/admin/cogs/products/[id] removes the tenant's own product with its
 * sellables, recipes and AI estimates, and cannot touch another tenant's product.
 */
import crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { DELETE as productDELETE } from '@/app/api/admin/cogs/products/[id]/route'
import { buildAuthedRequest, cleanupTenant, createTenantForTest, getServiceClient, type TestTenant } from './helpers/tenant'

const db = getServiceClient()
const tag = () => crypto.randomBytes(5).toString('hex').toUpperCase()

let tenantA: TestTenant
let tenantB: TestTenant
const ids: Record<string, string> = {}

beforeAll(async () => {
  ;[tenantA, tenantB] = await Promise.all([createTenantForTest('proddel-a'), createTenantForTest('proddel-b')])
  const insert = async (t: TestTenant, table: string, row: Record<string, unknown>) => {
    const { data, error } = await db.from(table).insert({ tenant_id: t.id, ...row }).select('id').single()
    if (error || !data) throw new Error(`${table}: ${error?.message}`)
    return data.id as string
  }
  ids.a = await insert(tenantA, 'cogs_products', { square_item_id: `ITEM${tag()}`, name: 'A latte' })
  ids.aSellable = await insert(tenantA, 'cogs_sellables', { product_id: ids.a, square_variation_id: `VAR${tag()}`, name: 'A latte' })
  ids.aRecipe = await insert(tenantA, 'cogs_product_recipes', {
    product_id: ids.a, effective_from: '2026-01-01T00:00:00Z', yield_qty: 1, yield_unit: 'each',
  })
  ids.aEstimate = await insert(tenantA, 'ai_recipe_estimates', {
    product_id: ids.a, square_product_id: `SQ${tag()}`, product_name: 'A latte', estimated_ingredients: [], review_status: 'pending',
  })
  ids.b = await insert(tenantB, 'cogs_products', { square_item_id: `ITEM${tag()}`, name: 'B latte' })
}, 60_000)

afterAll(async () => {
  await cleanupTenant(tenantA)
  await cleanupTenant(tenantB)
}, 60_000)

const del = (t: TestTenant, id: string) =>
  productDELETE(buildAuthedRequest({ tenant: t, method: 'DELETE', url: `/api/admin/cogs/products/${id}` }), {
    params: Promise.resolve({ id }),
  })

const exists = async (table: string, id: string) =>
  ((await db.from(table).select('id').eq('id', id).maybeSingle()).data ?? null) !== null

describe('DELETE /api/admin/cogs/products/[id] (MOK-262)', () => {
  it("can't delete another tenant's product", async () => {
    expect((await del(tenantA, ids.b)).status).toBe(404)
    expect(await exists('cogs_products', ids.b)).toBe(true)
  })

  it('deletes its own product with sellables, recipes and estimates', async () => {
    const res = await del(tenantA, ids.a)
    expect(res.status).toBe(200)
    for (const [table, id] of [
      ['cogs_products', ids.a],
      ['cogs_sellables', ids.aSellable],
      ['cogs_product_recipes', ids.aRecipe],
      ['ai_recipe_estimates', ids.aEstimate],
    ]) {
      expect(await exists(table, id)).toBe(false)
    }
    expect(await exists('cogs_products', ids.b)).toBe(true)
    expect((await del(tenantA, ids.a)).status).toBe(404)
  })
})
