/**
 * MOK-246 (D5): every Phase D route refuses staff and unauthenticated callers, and the cron
 * sales sync refuses a missing or wrong bearer. One row per route+method: a new route is one
 * more line.
 */
import crypto from 'node:crypto'
import type { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/square/sales-sync', async () => {
  const actual = await vi.importActual<typeof import('@/lib/square/sales-sync')>('@/lib/square/sales-sync')
  return { ...actual, runSalesSync: vi.fn(async () => ({ ok: true, metrics: {} })) }
})

import * as generate from '@/app/api/admin/cogs/recipes/generate/route'
import * as approve from '@/app/api/admin/cogs/recipes/[id]/approve/route'
import * as reject from '@/app/api/admin/cogs/recipes/[id]/reject/route'
import * as recipes from '@/app/api/admin/cogs/recipes/route'
import * as batches from '@/app/api/admin/cogs/recipes/batches/route'
import * as resume from '@/app/api/admin/cogs/recipes/batches/[id]/resume/route'
import * as catalogSync from '@/app/api/admin/cogs/catalog/sync-square/route'
import * as margins from '@/app/api/admin/cogs/margins/route'
import * as productRecipes from '@/app/api/admin/cogs/product-recipes/route'
import * as productRecipe from '@/app/api/admin/cogs/product-recipes/[id]/route'
import * as modifierRecipes from '@/app/api/admin/cogs/modifier-option-recipes/route'
import * as modifierRecipe from '@/app/api/admin/cogs/modifier-option-recipes/[id]/route'
import * as overrides from '@/app/api/admin/cogs/sellable-overrides/route'
import * as override from '@/app/api/admin/cogs/sellable-overrides/[id]/route'
import * as sellables from '@/app/api/admin/cogs/sellables/route'
import * as products from '@/app/api/admin/cogs/products/route'
import * as product from '@/app/api/admin/cogs/products/[id]/route'
import * as periods from '@/app/api/admin/cogs/periods/route'
import * as periodClose from '@/app/api/admin/cogs/periods/[id]/close/route'
import * as report from '@/app/api/admin/cogs/report/route'
import * as salesSync from '@/app/api/admin/inventory/sales-sync/route'
import * as cronSalesSync from '@/app/api/cron/sales-sync/route'

import { buildAuthedRequest, cleanupTenant, createTenantForTest, getServiceClient, type TestTenant } from './helpers/tenant'

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
const fakeId = () => crypto.randomUUID()

const ROUTES: Array<{ name: string; method: string; url: string; handler: unknown; body?: unknown; id?: boolean }> = [
  { name: 'recipes/generate', method: 'POST', url: '/api/admin/cogs/recipes/generate', handler: generate.POST, body: { product_ids: [fakeId()] } },
  { name: 'recipes/[id]/approve', method: 'POST', url: '/api/admin/cogs/recipes/x/approve', handler: approve.POST, body: {}, id: true },
  { name: 'recipes/[id]/reject', method: 'POST', url: '/api/admin/cogs/recipes/x/reject', handler: reject.POST, body: {}, id: true },
  { name: 'recipes GET', method: 'GET', url: '/api/admin/cogs/recipes', handler: recipes.GET },
  { name: 'recipes/batches GET', method: 'GET', url: '/api/admin/cogs/recipes/batches', handler: batches.GET },
  { name: 'recipes/batches POST', method: 'POST', url: '/api/admin/cogs/recipes/batches', handler: batches.POST, body: {} },
  { name: 'recipes/batches/[id]/resume', method: 'POST', url: '/api/admin/cogs/recipes/batches/x/resume', handler: resume.POST, body: {}, id: true },
  { name: 'catalog/sync-square', method: 'POST', url: '/api/admin/cogs/catalog/sync-square', handler: catalogSync.POST, body: { dryRun: true } },
  { name: 'margins', method: 'GET', url: '/api/admin/cogs/margins', handler: margins.GET },
  { name: 'product-recipes GET', method: 'GET', url: '/api/admin/cogs/product-recipes', handler: productRecipes.GET },
  { name: 'product-recipes POST', method: 'POST', url: '/api/admin/cogs/product-recipes', handler: productRecipes.POST, body: {} },
  { name: 'product-recipes/[id] PUT', method: 'PUT', url: '/api/admin/cogs/product-recipes/x', handler: productRecipe.PUT, body: {}, id: true },
  { name: 'modifier-option-recipes POST', method: 'POST', url: '/api/admin/cogs/modifier-option-recipes', handler: modifierRecipes.POST, body: {} },
  { name: 'modifier-option-recipes/[id] PUT', method: 'PUT', url: '/api/admin/cogs/modifier-option-recipes/x', handler: modifierRecipe.PUT, body: {}, id: true },
  { name: 'sellable-overrides POST', method: 'POST', url: '/api/admin/cogs/sellable-overrides', handler: overrides.POST, body: {} },
  { name: 'sellable-overrides/[id] PUT', method: 'PUT', url: '/api/admin/cogs/sellable-overrides/x', handler: override.PUT, body: {}, id: true },
  { name: 'sellables POST', method: 'POST', url: '/api/admin/cogs/sellables', handler: sellables.POST, body: {} },
  { name: 'products POST', method: 'POST', url: '/api/admin/cogs/products', handler: products.POST, body: {} },
  { name: 'products/[id] DELETE', method: 'DELETE', url: '/api/admin/cogs/products/x', handler: product.DELETE, id: true },
  { name: 'periods POST', method: 'POST', url: '/api/admin/cogs/periods', handler: periods.POST, body: {} },
  { name: 'periods/[id]/close', method: 'POST', url: '/api/admin/cogs/periods/x/close', handler: periodClose.POST, body: {}, id: true },
  { name: 'report', method: 'GET', url: '/api/admin/cogs/report', handler: report.GET },
  { name: 'inventory/sales-sync', method: 'POST', url: '/api/admin/inventory/sales-sync', handler: salesSync.POST, body: {} },
]

describe('Phase D routes — RBAC (MOK-246)', () => {
  let tenant: TestTenant
  const db = getServiceClient()
  const setRole = (role: string) =>
    db.from('tenant_memberships').update({ role }).eq('tenant_id', tenant.id).eq('user_id', tenant.adminUserId)

  beforeAll(async () => {
    tenant = await createTenantForTest()
  })
  afterAll(async () => {
    await cleanupTenant(tenant)
  })

  const call = (r: (typeof ROUTES)[number], t: TestTenant) =>
    (r.handler as Handler)(
      buildAuthedRequest({ tenant: t, method: r.method, url: r.url, body: r.body }),
      { params: Promise.resolve({ id: fakeId(), orderId: fakeId() }) },
    )

  it('every route refuses staff with 403', async () => {
    await setRole('staff')
    try {
      const results: Record<string, number> = {}
      for (const r of ROUTES) results[r.name] = (await call(r, tenant)).status
      expect(results).toEqual(Object.fromEntries(ROUTES.map(r => [r.name, 403])))
    } finally {
      await setRole('admin')
    }
  })

  it('every route refuses an unauthenticated caller with 401 or 403', async () => {
    const anon = { ...tenant, sessionCookies: [] }
    const bad: Record<string, number> = {}
    for (const r of ROUTES) {
      const status = (await call(r, anon)).status
      if (status !== 401 && status !== 403) bad[r.name] = status
    }
    expect(bad).toEqual({})
  })

  it('cron sales sync refuses a missing or wrong bearer', async () => {
    const prev = process.env.CRON_SECRET
    process.env.CRON_SECRET = `cron-${crypto.randomBytes(8).toString('hex')}`
    try {
      for (const auth of [undefined, 'Bearer wrong']) {
        const req = buildAuthedRequest({
          tenant,
          method: 'GET',
          url: '/api/cron/sales-sync',
          headers: auth ? { authorization: auth } : {},
        })
        const handler = (cronSalesSync as unknown as { GET?: Handler; POST?: Handler }).GET ?? (cronSalesSync as unknown as { POST: Handler }).POST
        expect((await handler(req, { params: Promise.resolve({}) })).status).toBe(401)
      }
    } finally {
      process.env.CRON_SECRET = prev
    }
  })
})
