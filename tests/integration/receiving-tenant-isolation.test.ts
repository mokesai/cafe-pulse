/**
 * MOK-259: receiving stock (invoice confirm, purchase-order receive) only touches the calling
 * tenant's rows, even when another tenant has the same Square ids, and both paths count a pack
 * row with no single row in packs.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import crypto from 'node:crypto'

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: async () => ({ data: { id: 'test-email-id' }, error: null }) }
  },
}))
vi.mock('@/lib/square/sales-sync', () => ({
  runSalesSync: async () => ({ ok: true }),
}))

import { PUT as confirmPUT } from '@/app/api/admin/invoices/[id]/confirm/route'
import { PATCH as poPATCH } from '@/app/api/admin/purchase-orders/[orderId]/route'
import {
  buildAuthedRequest,
  cleanupTenant,
  createInvoice,
  createPurchaseOrder,
  createSupplier,
  createTenantForTest,
  getServiceClient,
  type TestTenant,
} from './helpers/tenant'

const DEFAULT_TENANT = '00000000-0000-0000-0000-000000000001'

async function insertRow(
  tenant: TestTenant,
  o: { name: string; pack_size: number; stock: number; item: string; variation: string | null; unit_cost?: number },
): Promise<string> {
  const { data, error } = await getServiceClient()
    .from('inventory_items')
    .insert({
      tenant_id: tenant.id,
      item_name: o.name,
      square_item_id: o.item,
      square_variation_id: o.variation,
      pack_size: o.pack_size,
      current_stock: o.stock,
      unit_cost: o.unit_cost ?? 1,
      unit_type: 'each',
      item_type: 'supply',
      minimum_threshold: 0,
      reorder_point: 0,
      location: 'main',
    })
    .select('id')
    .single()
  if (error || !data) throw new Error(`insert inventory row: ${error?.message}`)
  return data.id
}

async function stockOf(id: string): Promise<number> {
  const { data } = await getServiceClient().from('inventory_items').select('current_stock').eq('id', id).single()
  return Number(data?.current_stock)
}

async function stockByTenant(tenantId: string, squareItemId: string): Promise<Record<string, number>> {
  const { data } = await getServiceClient()
    .from('inventory_items')
    .select('id, current_stock')
    .eq('tenant_id', tenantId)
    .eq('square_item_id', squareItemId)
  return Object.fromEntries((data ?? []).map(r => [r.id, Number(r.current_stock)]))
}

async function confirmInvoice(tenant: TestTenant, matchedItemId: string, packs: number) {
  const svc = getServiceClient()
  const supplier = await createSupplier(tenant)
  const invoice = await createInvoice(tenant, { supplier_id: supplier.id, status: 'parsed' })
  const { error } = await svc.from('invoice_items').insert({
    tenant_id: tenant.id,
    invoice_id: invoice.id,
    line_number: 1,
    item_description: 'Croissant 4pk',
    quantity: packs,
    unit_price: 6,
    total_price: 6 * packs,
    matched_item_id: matchedItemId,
    match_method: 'manual',
  })
  if (error) throw new Error(`insert invoice item: ${error.message}`)
  const res = await confirmPUT(
    buildAuthedRequest({ tenant, method: 'PUT', url: `/api/admin/invoices/${invoice.id}/confirm`, body: {} }),
    { params: Promise.resolve({ id: invoice.id }) },
  )
  return { res, invoice }
}

async function receivePO(tenant: TestTenant, itemId: string, pieces: number) {
  const supplier = await createSupplier(tenant)
  const po = await createPurchaseOrder(tenant, {
    supplier_id: supplier.id,
    inventory_item_id: itemId,
    status: 'sent',
    quantity_ordered: pieces,
  })
  const res = await poPATCH(
    buildAuthedRequest({ tenant, method: 'PATCH', url: `/api/admin/purchase-orders/${po.id}`, body: { status: 'received' } }),
    { params: Promise.resolve({ orderId: po.id }) },
  )
  return { res, po }
}

describe('receiving — tenant isolation and pack counting (MOK-259)', () => {
  let tenantA: TestTenant | undefined
  let tenantB: TestTenant | undefined
  const sharedItem = `SQ-ITEM-${crypto.randomBytes(4).toString('hex')}`
  const sharedVar = `SQ-VAR-${crypto.randomBytes(4).toString('hex')}`
  const ids: Record<string, string> = {}

  beforeAll(async () => {
    tenantA = await createTenantForTest()
    tenantB = await createTenantForTest()
    process.env.RESEND_API_KEY ??= 'test-resend-key'
    // Both tenants have the same Square ids: a 4-pack row and its single row.
    for (const [key, t] of [['A', tenantA], ['B', tenantB]] as const) {
      ids[`${key}pack`] = await insertRow(t, { name: 'Croissant 4pk', pack_size: 4, stock: 0, item: sharedItem, variation: sharedVar, unit_cost: 1.5 })
      ids[`${key}single`] = await insertRow(t, { name: 'Croissant', pack_size: 1, stock: 10, item: sharedItem, variation: sharedVar, unit_cost: 1.5 })
    }
  })

  afterAll(async () => {
    await Promise.all([cleanupTenant(tenantA), cleanupTenant(tenantB)])
  })

  it('invoice confirm: A’s packs land on A’s single row; B and littlecafe are untouched', async () => {
    if (!tenantA || !tenantB) throw new Error('setup failed')
    const beforeB = await stockByTenant(tenantB.id, sharedItem)
    const beforeDefault = await stockByTenant(DEFAULT_TENANT, sharedItem)
    const beforeA = await stockOf(ids.Asingle)

    const { res, invoice } = await confirmInvoice(tenantA, ids.Apack, 3)
    expect(res.status).toBe(200)

    expect(await stockOf(ids.Asingle)).toBe(beforeA + 12)
    expect(await stockOf(ids.Apack)).toBe(0)
    expect(await stockByTenant(tenantB.id, sharedItem)).toEqual(beforeB)
    expect(await stockByTenant(DEFAULT_TENANT, sharedItem)).toEqual(beforeDefault)

    const { data: moves } = await getServiceClient()
      .from('stock_movements')
      .select('tenant_id, inventory_item_id, movement_type, quantity_change, previous_stock, new_stock')
      .eq('reference_id', invoice.id)
    expect(moves).toEqual([
      expect.objectContaining({
        tenant_id: tenantA.id,
        inventory_item_id: ids.Asingle,
        movement_type: 'purchase',
        quantity_change: 12,
        previous_stock: beforeA,
        new_stock: beforeA + 12,
      }),
    ])
  })

  it('PO receive: A’s pieces land on A’s single row; B is untouched', async () => {
    if (!tenantA || !tenantB) throw new Error('setup failed')
    const beforeB = await stockByTenant(tenantB.id, sharedItem)
    const beforeA = await stockOf(ids.Asingle)

    const { res, po } = await receivePO(tenantA, ids.Apack, 8)
    expect(res.status).toBe(200)

    expect(await stockOf(ids.Asingle)).toBe(beforeA + 8)
    expect(await stockByTenant(tenantB.id, sharedItem)).toEqual(beforeB)

    const { data: moves } = await getServiceClient()
      .from('stock_movements')
      .select('tenant_id, inventory_item_id, quantity_change')
      .eq('reference_id', po.id)
    expect(moves).toEqual([expect.objectContaining({ tenant_id: tenantA.id, inventory_item_id: ids.Asingle, quantity_change: 8 })])
  })

  it('a pack row with no single row is counted in packs by both paths', async () => {
    if (!tenantA) throw new Error('setup failed')
    const lonelyItem = `SQ-LONELY-${crypto.randomBytes(4).toString('hex')}`
    const caseRow = await insertRow(tenantA, { name: 'Clamshell case', pack_size: 100, stock: 1, item: lonelyItem, variation: null })

    const inv = await confirmInvoice(tenantA, caseRow, 2) // 2 cases
    expect(inv.res.status).toBe(200)
    expect(await stockOf(caseRow)).toBe(3)

    const po = await receivePO(tenantA, caseRow, 50) // 50 pieces = half a case
    expect(po.res.status).toBe(200)
    expect(await stockOf(caseRow)).toBe(3.5)
  })

  it('an invoice line pointing at another tenant’s item changes nothing', async () => {
    if (!tenantA || !tenantB) throw new Error('setup failed')
    const beforeB = await stockByTenant(tenantB.id, sharedItem)
    const beforeA = await stockByTenant(tenantA.id, sharedItem)

    const { res } = await confirmInvoice(tenantA, ids.Bpack, 5)
    expect(res.status).toBe(200)

    expect(await stockByTenant(tenantB.id, sharedItem)).toEqual(beforeB)
    expect(await stockByTenant(tenantA.id, sharedItem)).toEqual(beforeA)
  })

  it('increment_inventory_stock refuses another tenant’s item', async () => {
    if (!tenantA || !tenantB) throw new Error('setup failed')
    const before = await stockOf(ids.Bsingle)
    const { error } = await getServiceClient().rpc('increment_inventory_stock', {
      p_tenant_id: tenantA.id,
      p_item_id: ids.Bsingle,
      p_quantity: 5,
    })
    expect(error?.message).toMatch(/not found for tenant/)
    expect(await stockOf(ids.Bsingle)).toBe(before)
  })
})
