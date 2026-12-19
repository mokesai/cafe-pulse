/**
 * MOK-106: Square webhooks are verified, queued and processed in the background.
 *
 * Square itself is never called: getTenantSquareConfig returns a fake config
 * for the test tenants, and the catalog and inventory sync functions are
 * replaced with mocks so each test decides whether the sync succeeds.
 */
import { createHmac, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { configs, runCatalogSync, processInventoryUpdates } = vi.hoisted(() => ({
  configs: new Map<string, Record<string, unknown>>(),
  runCatalogSync: vi.fn(),
  processInventoryUpdates: vi.fn(),
}))

vi.mock('@/lib/square/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/square/config')>()
  return {
    ...actual,
    getTenantSquareConfig: async (tenantId: string) => configs.get(tenantId) ?? null,
  }
})
vi.mock('@/lib/square/webhooks/catalog-sync', () => ({ runCatalogSync }))
vi.mock('@/lib/square/webhooks/inventory-sync', () => ({ processInventoryUpdates }))

import { POST as catalogPOST } from '@/app/api/webhooks/square/catalog/route'
import { POST as inventoryPOST } from '@/app/api/webhooks/square/inventory/route'
import { POST as combinedPOST } from '@/app/api/webhooks/square/route'
import { POST as workerPOST } from '@/app/api/internal/square-webhooks/process/route'
import { processSquareWebhookJobs } from '@/lib/square/webhooks/queue'
import { cleanupTenant, createTenantForTest, getServiceClient, type TestTenant } from './helpers/tenant'

const KEY = 'itest-square-signature-key'
const BASE = 'https://itest.cafepulse.example'
const CATALOG_PATH = '/api/webhooks/square/catalog'
const INVENTORY_PATH = '/api/webhooks/square/inventory'
const COMBINED_PATH = '/api/webhooks/square'
const WORKER_SECRET = 'itest-worker-secret'

let a: TestTenant
let b: TestTenant
let unsigned: TestTenant
const merchant = (t: TestTenant) => `ITEST-${t.id}`

function webhook(path: string, payload: Record<string, unknown>, opts: { key?: string | null; tamper?: boolean } = {}) {
  const body = JSON.stringify(payload)
  const headers = new Headers({ 'content-type': 'application/json' })
  const key = opts.key === undefined ? KEY : opts.key
  if (key) {
    const sig = createHmac('sha256', key).update(BASE + path + body).digest('base64')
    headers.set('x-square-hmacsha256-signature', sig)
  }
  return new NextRequest(new URL(path, 'http://localhost'), {
    method: 'POST',
    headers,
    body: opts.tamper ? body.replace('}', ',"x":1}') : body,
  })
}

const catalogEvent = (t: TestTenant, eventId = `evt-${randomUUID()}`) => ({
  type: 'catalog.version.updated',
  event_id: eventId,
  created_at: new Date().toISOString(),
  merchant_id: merchant(t),
  data: { type: 'catalog_version', object: { catalog_version: { updated_at: new Date().toISOString() } } },
})

const inventoryEvent = (t: TestTenant, eventId = `evt-${randomUUID()}`) => ({
  type: 'inventory.count.updated',
  event_id: eventId,
  created_at: new Date().toISOString(),
  merchant_id: merchant(t),
  data: { type: 'inventory_counts', object: { inventory_counts: [] } },
})

async function jobsFor(t: TestTenant) {
  const { data, error } = await getServiceClient()
    .from('square_webhook_jobs')
    .select('*')
    .eq('tenant_id', t.id)
    .order('received_at')
  if (error) throw error
  return data ?? []
}

async function insertJob(t: TestTenant, fields: Record<string, unknown> = {}) {
  const { data, error } = await getServiceClient()
    .from('square_webhook_jobs')
    .insert({
      tenant_id: t.id,
      event_id: `evt-${randomUUID()}`,
      event_type: 'catalog.version.updated',
      payload: {},
      ...fields,
    })
    .select('*')
    .single()
  if (error) throw error
  return data
}

beforeAll(async () => {
  process.env.SQUARE_WEBHOOK_BASE_URL = BASE
  process.env.SQUARE_WEBHOOK_WORKER_SECRET = WORKER_SECRET
  delete process.env.SQUARE_WEBHOOK_MODE
  delete process.env.SQUARE_WEBHOOK_ALLOW_UNSIGNED

  ;[a, b, unsigned] = await Promise.all([
    createTenantForTest('sqwh-a'),
    createTenantForTest('sqwh-b'),
    createTenantForTest('sqwh-unsigned'),
  ])
  const supabase = getServiceClient()
  for (const t of [a, b, unsigned]) {
    const { error } = await supabase.from('tenants').update({ square_merchant_id: merchant(t) }).eq('id', t.id)
    if (error) throw error
  }
  const config = (key?: string) => ({
    accessToken: 'unused',
    applicationId: 'unused',
    locationId: 'LOC1',
    environment: 'sandbox',
    webhookSignatureKey: key,
  })
  configs.set(a.id, config(KEY))
  configs.set(b.id, config(KEY))
  configs.set(unsigned.id, config(undefined))
})

afterAll(async () => {
  await Promise.all([a, b, unsigned].map((t) => cleanupTenant(t)))
})

beforeEach(async () => {
  runCatalogSync.mockReset()
  processInventoryUpdates.mockReset()
  await getServiceClient().from('square_webhook_jobs').delete().in('tenant_id', [a.id, b.id, unsigned.id])
})

describe('Square webhook routes — MOK-106', () => {
  it('queues a signed event for the right tenant only and answers without syncing', async () => {
    const event = catalogEvent(a)
    const res = await catalogPOST(webhook(CATALOG_PATH, event))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, queued: true, event_id: event.event_id })

    expect(runCatalogSync).not.toHaveBeenCalled()
    const jobs = await jobsFor(a)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ event_id: event.event_id, status: 'pending', event_type: 'catalog.version.updated' })
    expect(await jobsFor(b)).toHaveLength(0)
  })

  it('stores a repeated event once', async () => {
    const event = catalogEvent(a)
    await catalogPOST(webhook(CATALOG_PATH, event))
    const res = await catalogPOST(webhook(CATALOG_PATH, event))
    expect(await res.json()).toMatchObject({ duplicate: true, queued: false })
    expect(await jobsFor(a)).toHaveLength(1)
  })

  it('lets two tenants use the same event ID', async () => {
    const id = `evt-${randomUUID()}`
    await catalogPOST(webhook(CATALOG_PATH, catalogEvent(a, id)))
    await catalogPOST(webhook(CATALOG_PATH, catalogEvent(b, id)))
    expect(await jobsFor(a)).toHaveLength(1)
    expect(await jobsFor(b)).toHaveLength(1)
  })

  it('rejects a bad signature, a changed body and a missing signature with 401', async () => {
    expect((await catalogPOST(webhook(CATALOG_PATH, catalogEvent(a), { key: 'wrong' }))).status).toBe(401)
    expect((await catalogPOST(webhook(CATALOG_PATH, catalogEvent(a), { tamper: true }))).status).toBe(401)
    expect((await catalogPOST(webhook(CATALOG_PATH, catalogEvent(a), { key: null }))).status).toBe(401)
    expect(await jobsFor(a)).toHaveLength(0)
  })

  it('rejects events for a tenant without a signature key', async () => {
    const res = await catalogPOST(webhook(CATALOG_PATH, catalogEvent(unsigned), { key: null }))
    expect(res.status).toBe(401)
    expect(await jobsFor(unsigned)).toHaveLength(0)
  })

  it('ignores unknown merchants and other event types', async () => {
    const stranger = { ...catalogEvent(a), merchant_id: `UNKNOWN-${randomUUID()}` }
    expect((await catalogPOST(webhook(CATALOG_PATH, stranger))).status).toBe(200)
    const wrongRoute = await inventoryPOST(webhook(INVENTORY_PATH, catalogEvent(a)))
    expect(await wrongRoute.json()).toMatchObject({ message: expect.stringContaining('Ignored') })
    expect(await jobsFor(a)).toHaveLength(0)
  })

  it('queues inventory events', async () => {
    const res = await inventoryPOST(webhook(INVENTORY_PATH, inventoryEvent(a)))
    expect(res.status).toBe(200)
    expect((await jobsFor(a))[0]).toMatchObject({ event_type: 'inventory.count.updated', status: 'pending' })
  })
})

describe('Combined Square webhook route — MOK-104', () => {
  it('queues catalog and inventory events signed with the one subscription key', async () => {
    const cat = catalogEvent(a)
    const inv = inventoryEvent(a)
    expect((await combinedPOST(webhook(COMBINED_PATH, cat))).status).toBe(200)
    expect((await combinedPOST(webhook(COMBINED_PATH, inv))).status).toBe(200)
    const jobs = await jobsFor(a)
    expect(jobs.map((j) => [j.event_id, j.event_type])).toEqual([
      [cat.event_id, 'catalog.version.updated'],
      [inv.event_id, 'inventory.count.updated'],
    ])
    expect(await jobsFor(b)).toHaveLength(0)
  })

  it('rejects a signature made for another route URL', async () => {
    const event = catalogEvent(a)
    const body = JSON.stringify(event)
    const sig = createHmac('sha256', KEY).update(BASE + CATALOG_PATH + body).digest('base64')
    const res = await combinedPOST(
      new NextRequest(new URL(COMBINED_PATH, 'http://localhost'), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-square-hmacsha256-signature': sig },
        body,
      }),
    )
    expect(res.status).toBe(401)
    expect(await jobsFor(a)).toHaveLength(0)
  })

  it('ignores other event types', async () => {
    const res = await combinedPOST(webhook(COMBINED_PATH, { ...catalogEvent(a), type: 'payment.created' }))
    expect(await res.json()).toMatchObject({ message: expect.stringContaining('Ignored') })
    expect(await jobsFor(a)).toHaveLength(0)
  })
})

describe('Square webhook worker — MOK-106', () => {
  it('rejects calls without the worker secret', async () => {
    const call = (auth?: string) =>
      workerPOST(
        new NextRequest('http://localhost/api/internal/square-webhooks/process', {
          method: 'POST',
          headers: auth ? { authorization: auth } : {},
        }),
      )
    expect((await call()).status).toBe(401)
    expect((await call('Bearer wrong')).status).toBe(401)
  })

  it('processes a tenant’s job as that tenant and records it in webhook_events', async () => {
    runCatalogSync.mockResolvedValue({ newItems: 1, updatedItems: 0, categories: 0 })
    const event = catalogEvent(a)
    await catalogPOST(webhook(CATALOG_PATH, event))
    await catalogPOST(webhook(CATALOG_PATH, catalogEvent(b)))

    const res = await workerPOST(
      new NextRequest(`http://localhost/api/internal/square-webhooks/process?tenant_id=${a.id}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${WORKER_SECRET}` },
      }),
    )
    expect(await res.json()).toMatchObject({ success: true, done: 1 })
    expect(runCatalogSync).toHaveBeenCalledTimes(1)
    expect(runCatalogSync.mock.calls[0][0]).toBe(a.id)

    expect((await jobsFor(a))[0]).toMatchObject({ status: 'done', attempts: 1 })
    expect((await jobsFor(b))[0]).toMatchObject({ status: 'pending', attempts: 0 })

    const { data: logged } = await getServiceClient().from('webhook_events').select('tenant_id').eq('event_id', event.event_id)
    expect(logged).toEqual([{ tenant_id: a.id }])
  })

  it('covers earlier catalog events with one sync', async () => {
    runCatalogSync.mockResolvedValue({ newItems: 0, updatedItems: 0, categories: 0 })
    for (let i = 0; i < 3; i++) await catalogPOST(webhook(CATALOG_PATH, catalogEvent(a)))

    const summary = await processSquareWebhookJobs({ tenantId: a.id })
    expect(runCatalogSync).toHaveBeenCalledTimes(1)
    expect(summary.done).toBe(1)
    const jobs = await jobsFor(a)
    expect(jobs.map((j) => j.status)).toEqual(['done', 'done', 'done'])
    expect(jobs[1].result).toEqual({ covered_by_job: jobs[0].id })
  })

  it('schedules a retry after a failure, then succeeds', async () => {
    runCatalogSync.mockRejectedValueOnce(new Error('Square API error: 503'))
    await catalogPOST(webhook(CATALOG_PATH, catalogEvent(a)))

    await processSquareWebhookJobs({ tenantId: a.id })
    let [job] = await jobsFor(a)
    expect(job).toMatchObject({ status: 'pending', attempts: 1, last_error: 'Square API error: 503' })
    const waitMs = new Date(job.next_attempt_at).getTime() - Date.now()
    expect(waitMs).toBeGreaterThan(30_000)
    expect(waitMs).toBeLessThanOrEqual(60_000)

    // Not due yet: nothing runs.
    expect((await processSquareWebhookJobs({ tenantId: a.id })).claimed).toBe(0)

    await getServiceClient().from('square_webhook_jobs').update({ next_attempt_at: new Date().toISOString() }).eq('id', job.id)
    runCatalogSync.mockResolvedValue({ newItems: 0, updatedItems: 0, categories: 0 })
    await processSquareWebhookJobs({ tenantId: a.id })
    ;[job] = await jobsFor(a)
    expect(job).toMatchObject({ status: 'done', attempts: 2, last_error: null })
  })

  it('moves a job to dead after its last attempt, keeping the error and payload', async () => {
    runCatalogSync.mockRejectedValue(new Error('still failing'))
    const job = await insertJob(a, { attempts: 5, max_attempts: 6, payload: { kept: true } })

    const summary = await processSquareWebhookJobs({ tenantId: a.id })
    expect(summary.dead).toBe(1)
    const [row] = await jobsFor(a)
    expect(row).toMatchObject({ id: job.id, status: 'dead', attempts: 6, last_error: 'still failing', payload: { kept: true } })
  })

  it('sends a job straight to dead when the tenant has no Square configuration', async () => {
    configs.delete(b.id)
    try {
      await insertJob(b)
      const summary = await processSquareWebhookJobs({ tenantId: b.id })
      expect(summary.dead).toBe(1)
      expect((await jobsFor(b))[0]).toMatchObject({ status: 'dead', attempts: 1 })
      expect(runCatalogSync).not.toHaveBeenCalled()
    } finally {
      configs.set(b.id, { accessToken: 'unused', applicationId: 'unused', locationId: 'LOC1', environment: 'sandbox', webhookSignatureKey: KEY })
    }
  })

  it('runs a tenant’s jobs in order and never hands out two at once', async () => {
    const first = await insertJob(a, { event_type: 'inventory.count.updated', payload: inventoryEvent(a) })
    await insertJob(a, { event_type: 'inventory.count.updated', payload: inventoryEvent(a) })

    const supabase = getServiceClient()
    const claims = await Promise.all(
      [1, 2, 3].map(() => supabase.rpc('claim_square_webhook_jobs', { p_limit: 5, p_tenant_id: a.id })),
    )
    const claimed = claims.flatMap((c) => c.data ?? [])
    expect(claimed.map((j: { id: string }) => j.id)).toEqual([first.id])
  })

  it('reclaims a job whose worker stopped', async () => {
    const stale = await insertJob(a, { status: 'processing', attempts: 1, locked_at: new Date(Date.now() - 11 * 60_000).toISOString() })
    const { data } = await getServiceClient().rpc('claim_square_webhook_jobs', { p_limit: 5, p_tenant_id: a.id })
    expect((data ?? []).map((j: { id: string; attempts: number }) => [j.id, j.attempts])).toEqual([[stale.id, 2]])
  })

  it('processes inventory events with the tenant’s location', async () => {
    processInventoryUpdates.mockResolvedValue({ processed: 0, updated: 0, notFound: 0, alertsCreated: 0, totalQuantityChange: 0 })
    const event = inventoryEvent(a)
    await inventoryPOST(webhook(INVENTORY_PATH, event))
    await processSquareWebhookJobs({ tenantId: a.id })
    expect(processInventoryUpdates).toHaveBeenCalledWith('LOC1', [], event.event_id, a.id)
    expect((await jobsFor(a))[0].status).toBe('done')
  })
})
