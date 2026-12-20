/**
 * MOK-179: an inventory item's container size (750 ml per syrup bottle) is saved through
 * PUT /api/admin/inventory, validated, clearable, and scoped to the caller's tenant.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { PUT as inventoryPUT } from '@/app/api/admin/inventory/route'
import { buildAuthedRequest, cleanupTenant, createTenantForTest, getServiceClient, type TestTenant } from './helpers/tenant'

let tenantA: TestTenant
let tenantB: TestTenant
const supabase = getServiceClient()

beforeAll(async () => {
  ;[tenantA, tenantB] = await Promise.all([createTenantForTest('size-a'), createTenantForTest('size-b')])
}, 60_000)

afterAll(async () => {
  await cleanupTenant(tenantA)
  await cleanupTenant(tenantB)
}, 60_000)

async function insertBottle(t: TestTenant) {
  const { data, error } = await supabase
    .from('inventory_items')
    .insert({
      tenant_id: t.id,
      square_item_id: `manual-vanilla-${t.slug}`,
      item_name: 'Torani Vanilla 750ml',
      current_stock: 2,
      unit_cost: 6.45,
      unit_type: 'each',
      item_type: 'ingredient',
    })
    .select('id')
    .single()
  if (error || !data) throw new Error(`insert failed: ${error?.message}`)
  return data.id as string
}

const put = (t: TestTenant, body: Record<string, unknown>) =>
  inventoryPUT(buildAuthedRequest({ tenant: t, method: 'PUT', url: '/api/admin/inventory', body }))

async function sizeOf(id: string) {
  const { data } = await supabase.from('inventory_items').select('content_qty, content_unit').eq('id', id).single()
  return { qty: data?.content_qty === null ? null : Number(data?.content_qty), unit: data?.content_unit ?? null }
}

describe('inventory container size (MOK-179)', () => {
  it('saves 750 ml per bottle, and clears it when both fields are emptied', async () => {
    const id = await insertBottle(tenantA)
    expect((await put(tenantA, { id, content_qty: '750', content_unit: 'ml' })).status).toBe(200)
    expect(await sizeOf(id)).toEqual({ qty: 750, unit: 'ml' })

    expect((await put(tenantA, { id, content_qty: '', content_unit: '' })).status).toBe(200)
    expect(await sizeOf(id)).toEqual({ qty: null, unit: null })
  })

  it('rejects a size with no unit, a zero size, or an unknown unit', async () => {
    const id = await insertBottle(tenantA)
    expect((await put(tenantA, { id, content_qty: 750 })).status).toBe(400)
    expect((await put(tenantA, { id, content_qty: 0, content_unit: 'ml' })).status).toBe(400)
    expect((await put(tenantA, { id, content_qty: 3, content_unit: 'pumps' })).status).toBe(400)
    expect(await sizeOf(id)).toEqual({ qty: null, unit: null })
  })

  it("can't set the size on tenant B's item", async () => {
    const idB = await insertBottle(tenantB)
    const res = await put(tenantA, { id: idB, content_qty: 750, content_unit: 'ml' })
    expect(res.status).not.toBe(200)
    expect(await sizeOf(idB)).toEqual({ qty: null, unit: null })
  })
})
