/**
 * MOK-258 — production sales sync recorded nothing for the cafe's tenant.
 *
 * 1. The default tenant synced the cafe's Square location with the deployment's env
 *    credentials and recorded its orders under itself. A tenant now skips a location
 *    another active tenant has claimed.
 * 2. The watermark only advanced on newly recorded orders, so a tenant whose batch was
 *    all already-recorded re-read the same orders forever. It now advances past every
 *    order read.
 */
import crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { locationOwnedByAnotherTenant, processSalesOrders } from '@/lib/square/sales-sync'
import { cleanupTenant, createTenantForTest, getServiceClient, type TestTenant } from './helpers/tenant'

let owner: TestTenant
let other: TestTenant
const LOCATION = `LTEST${crypto.randomBytes(5).toString('hex').toUpperCase()}`

beforeAll(async () => {
  ;[owner, other] = await Promise.all([createTenantForTest('locown'), createTenantForTest('locoth')])
  const { error } = await getServiceClient().from('tenants').update({ square_location_id: LOCATION }).eq('id', owner.id)
  if (error) throw new Error(error.message)
}, 60_000)

afterAll(async () => {
  await cleanupTenant(owner)
  await cleanupTenant(other)
}, 60_000)

describe('sales sync location ownership (MOK-258)', () => {
  it('skips a location another tenant has claimed, but not your own or an unclaimed one', async () => {
    const db = getServiceClient()
    expect(await locationOwnedByAnotherTenant(db, other.id, LOCATION)).toBe(true)
    expect(await locationOwnedByAnotherTenant(db, owner.id, LOCATION)).toBe(false)
    expect(await locationOwnedByAnotherTenant(db, other.id, `${LOCATION}X`)).toBe(false)
  })
})

describe('sales sync watermark (MOK-258)', () => {
  it('moves past orders that were already recorded', async () => {
    const db = getServiceClient()
    const orderId = `itest-wm-${crypto.randomBytes(6).toString('hex')}`
    const createdAt = '2026-11-02T10:00:00.000Z'
    const { error } = await db.from('sales_transactions').insert({
      tenant_id: owner.id, square_order_id: orderId, location_id: LOCATION, ordered_at: createdAt, raw_payload: {},
    })
    if (error) throw new Error(error.message)

    const { data: run } = await db
      .from('inventory_sales_sync_runs')
      .insert({ tenant_id: owner.id, status: 'pending' })
      .select('id')
      .single()

    const { metrics, latestOrderedAt } = await processSalesOrders(
      db,
      owner.id,
      [{ id: orderId, location_id: LOCATION, created_at: createdAt, line_items: [] }],
      { syncRunId: run!.id, sinceTimestamp: '2026-11-01T00:00:00.000Z' },
    )
    expect(metrics.ordersProcessed).toBe(0)
    expect(latestOrderedAt).toBe(createdAt)
  })
})
