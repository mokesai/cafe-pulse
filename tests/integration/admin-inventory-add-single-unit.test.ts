/**
 * MOK-260 — POST /api/admin/inventory/[id]/add-single-unit turns a box-counted row into a pack
 * pair (add_single_unit_row database function).
 *
 * Coverage:
 *   - a box-counted row becomes the pack row; a new single row gets the stock in pieces, the cost
 *     per piece and the low-stock levels; both rows get a transfer movement
 *   - default low-stock levels are the box levels × pieces per box
 *   - an existing pack row with no single row keeps its own pack size
 *   - refused: already paired (409), bad input (400), unknown or malformed id (404)
 *   - tenant isolation: tenant A can't split tenant B's row, and nothing is written to tenant B
 *     or the default littlecafe tenant
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { POST as addSingleUnitPOST } from '@/app/api/admin/inventory/[id]/add-single-unit/route'

import {
  buildAuthedRequest,
  cleanupTenant,
  createInventoryItem,
  createTenantForTest,
  getServiceClient,
  type TestTenant,
} from './helpers/tenant'

const DEFAULT_TENANT = '00000000-0000-0000-0000-000000000001'

let tenantA: TestTenant
let tenantB: TestTenant

beforeAll(async () => {
  tenantA = await createTenantForTest('add-single-a')
  tenantB = await createTenantForTest('add-single-b')
})

afterAll(async () => {
  await cleanupTenant(tenantA)
  await cleanupTenant(tenantB)
})

function call(tenant: TestTenant, id: string, body: unknown) {
  const req = buildAuthedRequest({
    tenant,
    method: 'POST',
    url: `/api/admin/inventory/${id}/add-single-unit`,
    body,
  })
  return addSingleUnitPOST(req, { params: Promise.resolve({ id }) })
}

/** A box-counted row: pack_size 1, priced per box, stock in boxes. */
async function boxRow(tenant: TestTenant, opts: { boxes?: number; boxPrice?: number; packSize?: number } = {}) {
  const row = await createInventoryItem(tenant, {
    item_name: 'Paper Bags 4lb, 2000ct',
    current_stock: opts.boxes ?? 2,
    unit_cost: opts.boxPrice ?? 45,
    pack_size: opts.packSize ?? 1,
  })
  const { error } = await getServiceClient()
    .from('inventory_items')
    .update({ package_cost: opts.boxPrice ?? 45 })
    .eq('id', row.id)
  if (error) throw new Error(`set package_cost: ${error.message}`)
  return row
}

async function rowsSharingSquareId(itemId: string) {
  const supabase = getServiceClient()
  const { data: anchor } = await supabase.from('inventory_items').select('square_item_id').eq('id', itemId).single()
  const { data } = await supabase
    .from('inventory_items')
    .select('id, tenant_id, item_name, pack_size, current_stock, unit_cost, package_cost, minimum_threshold, reorder_point, item_type')
    .eq('square_item_id', anchor!.square_item_id)
    .is('deleted_at', null)
    .order('pack_size', { ascending: false })
  return (data ?? []).map((r) => ({
    ...r,
    pack_size: Number(r.pack_size),
    current_stock: Number(r.current_stock),
    unit_cost: Number(r.unit_cost),
    package_cost: r.package_cost == null ? null : Number(r.package_cost),
  }))
}

describe('POST /api/admin/inventory/[id]/add-single-unit (MOK-260)', () => {
  it('turns a box-counted row into a pack pair and moves the stock as pieces', async () => {
    const row = await boxRow(tenantA, { boxes: 2, boxPrice: 45 })

    const res = await call(tenantA, row.id, {
      pack_size: 2000,
      single_name: 'Paper Bag 4lb',
      minimum_threshold: 1000,
      reorder_point: 2000,
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ success: true, pack_item_id: row.id, pack_size: 2000, boxes_moved: 2, single_stock: 4000 })
    expect(Number(body.piece_cost)).toBe(0.0225)

    const [pack, single] = await rowsSharingSquareId(row.id)
    expect(pack).toMatchObject({ id: row.id, pack_size: 2000, current_stock: 0, unit_cost: 0.0225, package_cost: 45 })
    expect(single).toMatchObject({
      id: body.single_item_id,
      tenant_id: tenantA.id,
      item_name: 'Paper Bag 4lb',
      pack_size: 1,
      current_stock: 4000,
      unit_cost: 0.0225,
      minimum_threshold: 1000,
      reorder_point: 2000,
      item_type: 'supply',
    })

    const { data: moves } = await getServiceClient()
      .from('stock_movements')
      .select('inventory_item_id, tenant_id, movement_type, quantity_change, notes')
      .in('inventory_item_id', [pack.id, single.id])
      .eq('movement_type', 'transfer')
    expect(moves).toHaveLength(2)
    const byItem = new Map((moves ?? []).map((m) => [m.inventory_item_id, m]))
    expect(Number(byItem.get(pack.id)!.quantity_change)).toBe(-2)
    expect(Number(byItem.get(single.id)!.quantity_change)).toBe(4000)
    expect(byItem.get(single.id)!.notes).toContain('(2 × 2000)')
    expect((moves ?? []).every((m) => m.tenant_id === tenantA.id)).toBe(true)
  })

  it('defaults the low-stock levels to the box levels × pieces per box', async () => {
    const row = await boxRow(tenantA, { boxes: 1, boxPrice: 30 }) // helper sets min 5, reorder 10
    const res = await call(tenantA, row.id, { pack_size: 2400, single_name: 'Straw' })
    expect(res.status).toBe(200)
    const [, single] = await rowsSharingSquareId(row.id)
    expect(single).toMatchObject({ minimum_threshold: 12000, reorder_point: 24000, current_stock: 2400 })
  })

  it('keeps the pack size of a row that is already a pack with no single row', async () => {
    // A case of 100 lids, $4.00 a case ($0.04 a piece), 3 cases on hand.
    const row = await createInventoryItem(tenantA, { item_name: 'Lids, 100ct', current_stock: 3, unit_cost: 0.04, pack_size: 100 })
    const res = await call(tenantA, row.id, { single_name: 'Lid' })
    expect(res.status).toBe(200)
    const [pack, single] = await rowsSharingSquareId(row.id)
    expect(pack).toMatchObject({ pack_size: 100, current_stock: 0, package_cost: 4 })
    expect(single).toMatchObject({ pack_size: 1, current_stock: 300, unit_cost: 0.04 })

    // A different size for an existing pack row is refused.
    const other = await createInventoryItem(tenantA, { current_stock: 1, unit_cost: 0.04, pack_size: 100 })
    const mismatch = await call(tenantA, other.id, { pack_size: 50, single_name: 'Lid' })
    expect(mismatch.status).toBe(400)
  })

  it('refuses a row that is already paired (409) and changes nothing', async () => {
    const row = await boxRow(tenantA)
    expect((await call(tenantA, row.id, { pack_size: 2000, single_name: 'Bag' })).status).toBe(200)
    const before = await rowsSharingSquareId(row.id)

    for (const id of before.map((r) => r.id)) {
      const res = await call(tenantA, id, { pack_size: 2000, single_name: 'Bag again' })
      expect(res.status).toBe(409)
      expect((await res.json()).code).toBe('ALREADY_PAIRED')
    }
    expect(await rowsSharingSquareId(row.id)).toEqual(before)
  })

  it('refuses bad input (400) before touching the row', async () => {
    const row = await boxRow(tenantA)
    const cases = [
      { pack_size: 1, single_name: 'Bag' },
      { pack_size: 2000, single_name: '  ' },
      { pack_size: 2000, single_name: 'Bag', minimum_threshold: 100, reorder_point: 10 },
      { single_name: 'Bag' }, // pack_size 1 row with no pieces per box: refused by the database
    ]
    for (const body of cases) {
      const res = await call(tenantA, row.id, body)
      expect(res.status).toBe(400)
    }
    const rows = await rowsSharingSquareId(row.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ pack_size: 1, current_stock: 2 })
  })

  it('returns 404 for an unknown or malformed id', async () => {
    expect((await call(tenantA, '00000000-0000-4000-8000-000000000000', { pack_size: 2000, single_name: 'Bag' })).status).toBe(404)
    expect((await call(tenantA, 'not-a-uuid', { pack_size: 2000, single_name: 'Bag' })).status).toBe(404)
  })

  it("tenant isolation: tenant A can't split tenant B's row, and nothing leaks to B or the default tenant", async () => {
    const rowB = await boxRow(tenantB, { boxes: 3 })
    const supabase = getServiceClient()
    const countRows = async (tenantId: string) =>
      (await supabase.from('inventory_items').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId)).count
    const defaultBefore = await countRows(DEFAULT_TENANT)

    // A's admin targets B's row: looks like it doesn't exist.
    const res = await call(tenantA, rowB.id, { pack_size: 2000, single_name: 'Stolen bag' })
    expect(res.status).toBe(404)

    // B's row is untouched and has no new sibling.
    const bRows = await rowsSharingSquareId(rowB.id)
    expect(bRows).toHaveLength(1)
    expect(bRows[0]).toMatchObject({ tenant_id: tenantB.id, pack_size: 1, current_stock: 3 })

    // A split by A writes only under A.
    const rowA = await boxRow(tenantA)
    const ok = await call(tenantA, rowA.id, { pack_size: 2000, single_name: 'Bag A' })
    expect(ok.status).toBe(200)
    const { single_item_id } = await ok.json()
    const { data: single } = await supabase.from('inventory_items').select('tenant_id').eq('id', single_item_id).single()
    expect(single!.tenant_id).toBe(tenantA.id)

    const { count: bNamed } = await supabase
      .from('inventory_items')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantB.id)
      .in('item_name', ['Stolen bag', 'Bag A'])
    expect(bNamed).toBe(0)
    expect(await countRows(DEFAULT_TENANT)).toBe(defaultBefore)
  })
})
