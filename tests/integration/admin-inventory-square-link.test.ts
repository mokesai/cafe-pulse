/**
 * MOK-255: the Admin UI Square picker saves an inventory row's Square item and
 * variation through PUT/POST /api/admin/inventory.
 *
 * Coverage:
 *   - a picked link is saved, and copied to the row's pack-pair rows when asked
 *   - without the flag, pack-pair rows keep their old link
 *   - a hand-typed Square id clears the stored link
 *   - invalid ids are rejected
 *   - POST saves a picked link on a new row
 *   - tenant isolation: tenant A can't edit tenant B's row, and copying a link
 *     never reaches tenant B's rows that share the same old Square id
 */
import crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { POST as inventoryPOST, PUT as inventoryPUT } from '@/app/api/admin/inventory/route'

import {
  buildAuthedRequest,
  cleanupTenant,
  createTenantForTest,
  getServiceClient,
  type TestTenant,
} from './helpers/tenant'

const sqId = () => crypto.randomBytes(12).toString('hex').toUpperCase().slice(0, 24)

let tenantA: TestTenant
let tenantB: TestTenant
const supabase = getServiceClient()

beforeAll(async () => {
  tenantA = await createTenantForTest('sqlink-a')
  tenantB = await createTenantForTest('sqlink-b')
}, 60_000)

afterAll(async () => {
  await cleanupTenant(tenantA)
  await cleanupTenant(tenantB)
}, 60_000)

async function insertRow(t: TestTenant, name: string, squareItemId: string, packSize = 1) {
  const { data, error } = await supabase
    .from('inventory_items')
    .insert({
      tenant_id: t.id,
      square_item_id: squareItemId,
      item_name: name,
      current_stock: 0,
      minimum_threshold: 0,
      reorder_point: 0,
      unit_cost: 1,
      unit_type: 'each',
      pack_size: packSize,
      is_ingredient: false,
      location: 'main',
    })
    .select('id')
    .single()
  if (error || !data) throw new Error(`insertRow failed: ${error?.message}`)
  return data.id as string
}

async function readRow(id: string) {
  const { data } = await supabase
    .from('inventory_items')
    .select('square_item_id, square_catalog_item_id, square_variation_id')
    .eq('id', id)
    .single()
  return data
}

function put(t: TestTenant, body: Record<string, unknown>) {
  return inventoryPUT(buildAuthedRequest({ tenant: t, method: 'PUT', url: '/api/admin/inventory', body }))
}

describe('PUT /api/admin/inventory Square link — MOK-255', () => {
  it('saves a picked link and copies it to the pack-pair rows when asked', async () => {
    const oldId = sqId()
    const item = sqId()
    const variation = sqId()
    const single = await insertRow(tenantA, 'Croissant single', oldId, 1)
    const pack = await insertRow(tenantA, 'Croissant 6pk', oldId, 6)
    const otherTenant = await insertRow(tenantB, 'Tenant B croissant', oldId, 1)

    const res = await put(tenantA, {
      id: single,
      square_item_id: variation,
      square_catalog_item_id: item,
      square_variation_id: variation,
      apply_square_link_to_pack_pair: true,
    })
    expect(res.status).toBe(200)
    expect((await res.json()).packPairRowsUpdated).toBe(1)

    const expected = { square_item_id: variation, square_catalog_item_id: item, square_variation_id: variation }
    expect(await readRow(single)).toEqual(expected)
    expect(await readRow(pack)).toEqual(expected)
    expect(await readRow(otherTenant)).toEqual({
      square_item_id: oldId,
      square_catalog_item_id: null,
      square_variation_id: null,
    })
  })

  it('leaves pack-pair rows alone without the flag', async () => {
    const oldId = sqId()
    const single = await insertRow(tenantA, 'Danish single', oldId, 1)
    const pack = await insertRow(tenantA, 'Danish 4pk', oldId, 4)
    const item = sqId()

    const res = await put(tenantA, { id: single, square_catalog_item_id: item, square_variation_id: null })
    expect(res.status).toBe(200)
    expect((await res.json()).packPairRowsUpdated).toBe(0)
    expect(await readRow(single)).toMatchObject({ square_catalog_item_id: item, square_variation_id: null })
    expect(await readRow(pack)).toMatchObject({ square_catalog_item_id: null })
  })

  it('clears the stored link when the Square id is typed by hand', async () => {
    const row = await insertRow(tenantA, 'Muffin', sqId())
    await supabase
      .from('inventory_items')
      .update({ square_catalog_item_id: sqId(), square_variation_id: sqId() })
      .eq('id', row)

    const typed = sqId()
    const res = await put(tenantA, { id: row, square_item_id: typed })
    expect(res.status).toBe(200)
    expect(await readRow(row)).toEqual({ square_item_id: typed, square_catalog_item_id: null, square_variation_id: null })
  })

  it('rejects a variation without an item and ids that are not Square ids', async () => {
    const row = await insertRow(tenantA, 'Egg Bites', sqId())
    expect((await put(tenantA, { id: row, square_variation_id: sqId() })).status).toBe(400)
    expect(
      (await put(tenantA, { id: row, square_catalog_item_id: 'not a square id', square_variation_id: null })).status
    ).toBe(400)
  })

  it("returns 404 for another tenant's row and leaves it unchanged", async () => {
    const oldId = sqId()
    const bRow = await insertRow(tenantB, 'Tenant B only', oldId)

    const res = await put(tenantA, {
      id: bRow,
      item_name: 'hijacked',
      square_catalog_item_id: sqId(),
      square_variation_id: null,
    })
    expect(res.status).toBe(404)

    const { data } = await supabase.from('inventory_items').select('item_name, square_catalog_item_id').eq('id', bRow).single()
    expect(data).toEqual({ item_name: 'Tenant B only', square_catalog_item_id: null })
  })
})

describe('POST /api/admin/inventory Square link — MOK-255', () => {
  it('saves a picked link on a new row under the calling tenant', async () => {
    const item = sqId()
    const variation = sqId()
    const res = await inventoryPOST(
      buildAuthedRequest({
        tenant: tenantA,
        method: 'POST',
        url: '/api/admin/inventory',
        body: {
          item_name: `Picked ${variation}`,
          current_stock: 0,
          item_type: 'prepackaged',
          square_item_id: variation,
          square_catalog_item_id: item,
          square_variation_id: variation,
        },
      })
    )
    expect(res.status).toBe(200)
    const { item: created } = await res.json()

    const { data } = await supabase
      .from('inventory_items')
      .select('tenant_id, square_catalog_item_id, square_variation_id')
      .eq('id', created.id)
      .single()
    expect(data).toEqual({ tenant_id: tenantA.id, square_catalog_item_id: item, square_variation_id: variation })
  })
})
