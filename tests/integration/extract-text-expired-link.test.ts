import { readFileSync } from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { GET } from '@/app/api/admin/invoices/[id]/extract-text/route'

import { cleanupTenant, createTenantForTest, getServiceClient, type TestTenant } from './helpers/tenant'

const KEY = 'extract-text-integration-key'
const PDF = path.resolve(__dirname, '../e2e/fixtures/pdfs/goldseal-invoice.pdf')

// MOK-243: pipeline requests have no signed-in user, and the link saved at upload expires.
describe('extract-text after the upload link expires', () => {
  let tenant: TestTenant | undefined
  let otherTenant: TestTenant | undefined
  let filePath: string
  let invoiceId: string

  beforeAll(async () => {
    vi.stubEnv('PIPELINE_SERVICE_KEY', KEY)
    tenant = await createTenantForTest()
    otherTenant = await createTenantForTest()
    const db = getServiceClient()

    filePath = `${tenant.id}/expired-link.pdf`
    const upload = await db.storage
      .from('invoices')
      .upload(filePath, readFileSync(PDF), { contentType: 'application/pdf' })
    if (upload.error) throw upload.error

    const { data, error } = await db
      .from('invoices')
      .insert({
        tenant_id: tenant.id,
        invoice_number: 'EXPIRED-LINK',
        invoice_date: '2026-01-01',
        status: 'parsed',
        file_path: filePath,
        file_type: 'application/pdf',
        file_url: `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/sign/invoices/${filePath}?token=expired`,
      })
      .select('id')
      .single()
    if (error) throw error
    invoiceId = data.id
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (filePath) await getServiceClient().storage.from('invoices').remove([filePath])
    await Promise.all([cleanupTenant(tenant), cleanupTenant(otherTenant)])
  })

  const extract = (tenantId: string) =>
    GET(
      new NextRequest(`http://localhost/api/admin/invoices/${invoiceId}/extract-text`, {
        headers: { 'X-Pipeline-Service-Key': KEY, 'X-Tenant-Id': tenantId },
      }),
      { params: Promise.resolve({ id: invoiceId }) },
    )

  it('reads the stored file', async () => {
    const body = await (await extract(tenant!.id)).json()
    expect(body).toMatchObject({ success: true })
    expect(body.text).toMatch(/gold\s*seal/i)
  })

  it("does not read another tenant's file", async () => {
    expect((await extract(otherTenant!.id)).status).toBe(404)
  })
})
