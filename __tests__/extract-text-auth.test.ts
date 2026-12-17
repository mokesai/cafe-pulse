import { NextRequest, NextResponse } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { filters, requireAdminAuth } = vi.hoisted(() => ({
  filters: [] as Array<[string, string]>,
  requireAdminAuth: vi.fn(),
}))

// Records the filters, then finds no invoice: 404 means the request was authorized.
vi.mock('@/lib/supabase/server', () => ({
  createServiceClient: () => {
    const query = {
      select: () => query,
      eq: (column: string, value: string) => {
        filters.push([column, value])
        return query
      },
      single: async () => ({ data: null, error: { message: 'not found' } }),
    }
    return { from: () => query }
  },
}))
vi.mock('@/lib/admin/middleware', () => ({
  requireAdminAuth,
  isAdminAuthSuccess: (result: unknown) => !(result instanceof NextResponse),
}))
vi.mock('@/lib/document/pdf-processor', () => ({
  processInvoiceFile: vi.fn(),
  validateInvoiceText: vi.fn(),
}))

import { GET } from '@/app/api/admin/invoices/[id]/extract-text/route'

const SECRET = 'pipeline-secret-for-tests'

const call = async (headers: Record<string, string>) =>
  (
    await GET(new NextRequest('http://localhost/api/admin/invoices/inv-1/extract-text', { headers }), {
      params: Promise.resolve({ id: 'inv-1' }),
    })
  ).status

describe('extract-text authentication', () => {
  beforeEach(() => {
    filters.length = 0
    requireAdminAuth.mockReset()
    requireAdminAuth.mockResolvedValue(NextResponse.json({}, { status: 401 }))
    vi.stubEnv('PIPELINE_SERVICE_KEY', SECRET)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('accepts the right key and limits the lookup to the given tenant', async () => {
    expect(await call({ 'X-Pipeline-Service-Key': SECRET, 'X-Tenant-Id': 'tenant-a' })).toBe(404)
    expect(filters).toContainEqual(['tenant_id', 'tenant-a'])
  })

  it.each([
    ['a different key of the same length', 'x'.repeat(SECRET.length)],
    ['a longer key', `${SECRET}x`],
    ['an empty key', ''],
  ])('rejects %s without a lookup', async (_label, key) => {
    expect(await call({ 'X-Pipeline-Service-Key': key, 'X-Tenant-Id': 'tenant-a' })).toBe(401)
    expect(filters).toEqual([])
  })

  it.each([undefined, ''])('rejects every key when the secret is %j', async (secret) => {
    vi.stubEnv('PIPELINE_SERVICE_KEY', secret)
    expect(await call({ 'X-Pipeline-Service-Key': SECRET, 'X-Tenant-Id': 'tenant-a' })).toBe(401)
    expect(await call({ 'X-Pipeline-Service-Key': '', 'X-Tenant-Id': 'tenant-a' })).toBe(401)
    expect(filters).toEqual([])
  })

  it('requires a tenant with the right key', async () => {
    expect(await call({ 'X-Pipeline-Service-Key': SECRET })).toBe(400)
  })

  it('requires an admin session when there is no key', async () => {
    expect(await call({ 'X-Tenant-Id': 'tenant-a' })).toBe(401)
    expect(filters).toEqual([])
  })

  it("uses the admin session's tenant, not the header", async () => {
    requireAdminAuth.mockResolvedValue({ tenantId: 'tenant-b' })
    expect(await call({ 'X-Tenant-Id': 'tenant-a' })).toBe(404)
    expect(filters).toContainEqual(['tenant_id', 'tenant-b'])
  })
})
