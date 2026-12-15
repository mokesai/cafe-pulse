import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { GET as metricsGET } from '@/app/api/admin/purchase-orders/metrics/route'
import { GET as ordersGET } from '@/app/api/admin/purchase-orders/route'
import { GET as suppliersGET, POST as suppliersPOST } from '@/app/api/admin/suppliers/route'

import {
  buildAuthedRequest,
  cleanupTenant,
  createInventoryItem,
  createPurchaseOrder,
  createSupplier,
  createTenantForTest,
  getServiceClient,
  type TestTenant,
} from './helpers/tenant'

describe('admin route guards — tenant isolation', () => {
  let tenantA: TestTenant
  let tenantB: TestTenant
  let supplierA: { id: string; name: string }
  let supplierB: { id: string; name: string }

  beforeAll(async () => {
    tenantA = await createTenantForTest()
    tenantB = await createTenantForTest()
    supplierA = await createSupplier(tenantA)
    supplierB = await createSupplier(tenantB)
    for (const [tenant, supplier] of [[tenantA, supplierA], [tenantB, supplierB]] as const) {
      const item = await createInventoryItem(tenant)
      await createPurchaseOrder(tenant, { supplier_id: supplier.id, inventory_item_id: item.id })
    }
  })

  afterAll(async () => {
    await Promise.all([cleanupTenant(tenantA), cleanupTenant(tenantB)])
  })

  /** Tenant A's session pointed at tenant B. */
  const crossTenant = (method: string, url: string, body?: unknown) =>
    buildAuthedRequest({
      tenant: { ...tenantA, id: tenantB.id, slug: tenantB.slug },
      method,
      url,
      body,
    })

  it('rejects reads from an admin of another tenant', async () => {
    expect((await suppliersGET(crossTenant('GET', '/api/admin/suppliers'))).status).toBe(403)
    expect((await ordersGET(crossTenant('GET', '/api/admin/purchase-orders'))).status).toBe(403)
    expect((await metricsGET(crossTenant('GET', '/api/admin/purchase-orders/metrics'))).status).toBe(403)
  })

  it('rejects writes from an admin of another tenant and stores nothing', async () => {
    const name = `Cross-tenant supplier ${tenantA.id}`
    const res = await suppliersPOST(crossTenant('POST', '/api/admin/suppliers', { name }))
    expect(res.status).toBe(403)

    const { data } = await getServiceClient().from('suppliers').select('id').eq('name', name)
    expect(data).toEqual([])
  })

  it.each([
    ['by default', () => ''],
    ["when asked for another tenant's supplier", () => `?supplierId=${supplierA.id}&supplierId=${supplierB.id}`],
  ])("metrics returns only the caller's suppliers %s", async (_label, query) => {
    const res = await metricsGET(
      buildAuthedRequest({
        tenant: tenantA,
        method: 'GET',
        url: `/api/admin/purchase-orders/metrics${query()}`,
      }),
    )
    expect(res.status).toBe(200)
    const body = JSON.stringify(await res.json())
    expect(body).toContain(supplierA.id)
    expect(body).not.toContain(supplierB.id)
  })
})
