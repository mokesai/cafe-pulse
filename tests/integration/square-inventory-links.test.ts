/**
 * MOK-255: Square catalog sync links inventory rows to Square and never
 * creates rows; Square stock counts update only the single row of a pack pair.
 *
 * Square is never called: fetch requests to Square's API are answered by a
 * fake catalog, and every other request (Supabase) goes through unchanged.
 */
import crypto from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/square/menu-sync', () => ({
  syncMenusFromSquare: vi.fn(async () => ({ warnings: [] })),
}))

import { linkInventoryToSquare } from '@/lib/square/inventory-links'
import { runCatalogSync } from '@/lib/square/webhooks/catalog-sync'
import { processInventoryUpdates } from '@/lib/square/webhooks/inventory-sync'
import type { SquareConfig } from '@/lib/square/types'
import { cleanupTenant, createTenantForTest, getServiceClient, type TestTenant } from './helpers/tenant'

const sqId = (prefix: string) =>
  `${prefix}${crypto.randomBytes(12).toString('hex').toUpperCase()}`.slice(0, 24)

// Square ids for one test run
const ITEM_SINGLE = sqId('ITM')
const VAR_SINGLE = sqId('VAR')
const ITEM_MULTI = sqId('ITM')
const VAR_MULTI_A = sqId('VAR')
const VAR_MULTI_B = sqId('VAR')
const ITEM_ONE_VAR = sqId('ITM')
const VAR_ONE_VAR = sqId('VAR')
const UNKNOWN = sqId('UNK')

const catalog = [
  { id: VAR_SINGLE, type: 'ITEM_VARIATION', item_variation_data: { item_id: ITEM_SINGLE } },
  { id: ITEM_MULTI, type: 'ITEM', item_data: { variations: [{ id: VAR_MULTI_A }, { id: VAR_MULTI_B }] } },
  { id: ITEM_ONE_VAR, type: 'ITEM', item_data: { variations: [{ id: VAR_ONE_VAR }] } },
]

const config = {
  accessToken: 'itest-token',
  environment: 'sandbox',
  locationId: 'ITEST-LOCATION',
  applicationId: 'itest-app',
} as unknown as SquareConfig

const realFetch = globalThis.fetch
const squareCalls: string[][] = []

function stubSquare() {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('squareupsandbox.com/v2/catalog/batch-retrieve')) {
      const ids: string[] = JSON.parse(String(init?.body)).object_ids
      squareCalls.push(ids)
      return new Response(JSON.stringify({ objects: catalog.filter((o) => ids.includes(o.id)) }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return realFetch(input, init)
  })
}

let tenantA: TestTenant
let tenantB: TestTenant
const supabase = getServiceClient()

async function insertRow(t: TestTenant, name: string, squareItemId: string, packSize = 1, stock = 0) {
  const { data, error } = await supabase
    .from('inventory_items')
    .insert({
      tenant_id: t.id,
      square_item_id: squareItemId,
      item_name: name,
      current_stock: stock,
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
  const { data, error } = await supabase
    .from('inventory_items')
    .select('item_name, current_stock, square_item_id, square_catalog_item_id, square_variation_id, supplier_id')
    .eq('id', id)
    .single()
  if (error || !data) throw new Error(`readRow failed: ${error?.message}`)
  return data
}

async function countRows(t: TestTenant) {
  const { count } = await supabase
    .from('inventory_items')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', t.id)
  return count ?? 0
}

const ids: Record<string, string> = {}

beforeAll(async () => {
  tenantA = await createTenantForTest('mok255a')
  tenantB = await createTenantForTest('mok255b')

  ids.single = await insertRow(tenantA, 'Jumex Mango single', VAR_SINGLE, 1, 5)
  ids.pack = await insertRow(tenantA, 'Jumex Variety 24 pk.', VAR_SINGLE, 24, 2)
  ids.multi = await insertRow(tenantA, 'Bubly assorted', ITEM_MULTI)
  ids.oneVar = await insertRow(tenantA, 'Coconut Water', ITEM_ONE_VAR)
  ids.manual = await insertRow(tenantA, 'Torani Lavender Syrup', `manual-${crypto.randomUUID()}`)
  ids.unknown = await insertRow(tenantA, 'Deleted Square item', UNKNOWN)
  ids.otherTenant = await insertRow(tenantB, 'Tenant B row, same Square id', VAR_SINGLE, 1, 7)
}, 60_000)

afterEach(() => {
  vi.unstubAllGlobals()
  squareCalls.length = 0
})

afterAll(async () => {
  await cleanupTenant(tenantA)
  await cleanupTenant(tenantB)
}, 60_000)

describe('linkInventoryToSquare — MOK-255', () => {
  it('dry run reports links without writing them', async () => {
    stubSquare()
    const result = await linkInventoryToSquare(supabase, tenantA.id, config, { dryRun: true })

    expect(result).toMatchObject({ checked: 5, linked: 3, itemOnly: 1, dryRun: true })
    expect(result.notFound).toEqual([{ squareItemId: UNKNOWN, itemNames: ['Deleted Square item'] }])
    expect((await readRow(ids.single)).square_variation_id).toBeNull()
  })

  it('links pack and single rows to the same item and variation, and skips manual ids', async () => {
    stubSquare()
    const result = await linkInventoryToSquare(supabase, tenantA.id, config)
    expect(result).toMatchObject({ checked: 5, linked: 3, itemOnly: 1, dryRun: false })

    // Only Square-looking ids were sent to Square
    expect(squareCalls.flat().sort()).toEqual([VAR_SINGLE, ITEM_MULTI, ITEM_ONE_VAR, UNKNOWN].sort())

    for (const key of ['single', 'pack']) {
      expect(await readRow(ids[key])).toMatchObject({
        square_catalog_item_id: ITEM_SINGLE,
        square_variation_id: VAR_SINGLE,
        square_item_id: VAR_SINGLE,
      })
    }
    expect(await readRow(ids.oneVar)).toMatchObject({
      square_catalog_item_id: ITEM_ONE_VAR,
      square_variation_id: VAR_ONE_VAR,
    })
    expect(await readRow(ids.multi)).toMatchObject({
      square_catalog_item_id: ITEM_MULTI,
      square_variation_id: null,
    })
    expect(await readRow(ids.manual)).toMatchObject({ square_catalog_item_id: null, square_variation_id: null })
    expect(await readRow(ids.unknown)).toMatchObject({ square_catalog_item_id: null, square_variation_id: null })
  })

  it('never touches another tenant that has the same Square id', async () => {
    expect(await readRow(ids.otherTenant)).toMatchObject({
      square_catalog_item_id: null,
      square_variation_id: null,
      current_stock: 7,
    })
  })

  it('a second run only looks up rows that are still unlinked', async () => {
    stubSquare()
    const result = await linkInventoryToSquare(supabase, tenantA.id, config)
    expect(result).toMatchObject({ checked: 1, linked: 0, itemOnly: 0 })
    expect(squareCalls.flat()).toEqual([UNKNOWN])
  })
})

describe('runCatalogSync — MOK-255', () => {
  it('creates no inventory rows and leaves names, stock and suppliers alone', async () => {
    stubSquare()
    const before = await countRows(tenantA)
    const single = await readRow(ids.single)

    const result = await runCatalogSync(tenantA.id, config)

    expect(result.menuSync.ok).toBe(true)
    expect(await countRows(tenantA)).toBe(before)
    expect(await readRow(ids.single)).toEqual(single)
  })
})

describe('processInventoryUpdates — MOK-255', () => {
  it('sets the single row from a Square count and never the pack row', async () => {
    const result = await processInventoryUpdates(
      config.locationId,
      [{ catalog_object_id: VAR_SINGLE, location_id: config.locationId, quantity: '30', state: 'IN_STOCK' }],
      `itest-${crypto.randomUUID()}`,
      tenantA.id
    )

    expect(result).toMatchObject({ processed: 1, updated: 1, notFound: 0 })
    expect((await readRow(ids.single)).current_stock).toBe(30)
    expect((await readRow(ids.pack)).current_stock).toBe(2)
    expect((await readRow(ids.otherTenant)).current_stock).toBe(7)
  })

  it('reports a count for an unlinked variation as not found', async () => {
    const result = await processInventoryUpdates(
      config.locationId,
      [{ catalog_object_id: VAR_MULTI_A, location_id: config.locationId, quantity: '3', state: 'IN_STOCK' }],
      `itest-${crypto.randomUUID()}`,
      tenantA.id
    )
    expect(result).toMatchObject({ processed: 1, updated: 0, notFound: 1 })
  })
})
