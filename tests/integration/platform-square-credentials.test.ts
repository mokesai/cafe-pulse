/**
 * MOK-256: saving Square credentials by hand stores the real merchant id,
 * refuses a bad token, and stays within the tenant the admin may manage.
 * Also checks that only the service role can run the credential functions.
 */
import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { createTenantForTest, cleanupTenant, getServiceClient, type TestTenant } from './helpers/tenant'
import { setTestCookies } from './setup'

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/email/service', () => ({ EmailService: {} }))

const lookup = vi.hoisted(() => ({ fn: vi.fn() }))
vi.mock('@/lib/square/merchant', async (orig) => ({
  ...(await orig<typeof import('@/lib/square/merchant')>()),
  fetchMerchantId: lookup.fn,
}))

import { connectSquareCredentials } from '@/app/platform/tenants/actions'

let A: TestTenant
let B: TestTenant
const db = getServiceClient()
const suffix = Date.now().toString(36).toUpperCase()

function form(token = 'tok-' + suffix) {
  const f = new FormData()
  f.set('access_token', token)
  f.set('application_id', 'sandbox-app-' + suffix)
  f.set('location_id', 'LOC' + suffix)
  return f
}

async function merchantOf(id: string) {
  const { data } = await db.from('tenants').select('square_merchant_id').eq('id', id).single()
  return data?.square_merchant_id ?? null
}

beforeAll(async () => {
  A = await createTenantForTest('itest-sqcred-a')
  B = await createTenantForTest('itest-sqcred-b')
  // A's admin is a platform admin scoped to tenant A only.
  const { error } = await db.from('platform_admins').insert({ user_id: A.adminUserId, role: 'tenant_admin', tenant_id: A.id })
  if (error) throw new Error(error.message)
}, 60_000)

afterAll(async () => {
  await db.from('platform_admins').delete().eq('user_id', A?.adminUserId ?? '')
  await cleanupTenant(A)
  await cleanupTenant(B)
})

beforeEach(() => {
  lookup.fn.mockReset()
  setTestCookies(Object.fromEntries(A.sessionCookies.map((c) => [c.name, c.value])))
})

describe('connectSquareCredentials (MOK-256)', () => {
  it('stores the real merchant id and the token', async () => {
    lookup.fn.mockResolvedValue({ ok: true, merchantId: 'MA' + suffix })
    const res = await connectSquareCredentials(A.id, form())
    expect(res).toEqual({ success: true })
    expect(lookup.fn).toHaveBeenCalledWith('tok-' + suffix, expect.any(String))
    expect(await merchantOf(A.id)).toBe('MA' + suffix)

    const { data } = await db.rpc('get_tenant_square_credentials_internal', { p_tenant_id: A.id })
    expect(data?.[0]?.access_token).toBe('tok-' + suffix)
    expect(await merchantOf(B.id)).toBeNull()
  })

  it('saves again over existing credentials without renaming the Vault secrets', async () => {
    lookup.fn.mockResolvedValue({ ok: true, merchantId: 'MA' + suffix })
    expect(await connectSquareCredentials(A.id, form('tok2-' + suffix))).toEqual({ success: true })
    const { data } = await db.rpc('get_tenant_square_credentials_internal', { p_tenant_id: A.id })
    expect(data?.[0]?.access_token).toBe('tok2-' + suffix)
    // Restore the first token so later tests can compare against it.
    expect(await connectSquareCredentials(A.id, form())).toEqual({ success: true })
  })

  it('stores an optional webhook signature key, and blank keeps it', async () => {
    lookup.fn.mockResolvedValue({ ok: true, merchantId: 'MA' + suffix })
    const f = form()
    f.set('webhook_signature_key', 'whk-' + suffix)
    expect(await connectSquareCredentials(A.id, f)).toEqual({ success: true })
    let { data } = await db.rpc('get_tenant_square_credentials_internal', { p_tenant_id: A.id })
    expect(data?.[0]?.webhook_signature_key).toBe('whk-' + suffix)

    // Saving again without a key keeps the stored one.
    expect(await connectSquareCredentials(A.id, form())).toEqual({ success: true })
    ;({ data } = await db.rpc('get_tenant_square_credentials_internal', { p_tenant_id: A.id }))
    expect(data?.[0]?.webhook_signature_key).toBe('whk-' + suffix)

    const { data: b } = await db.from('tenants').select('square_webhook_key_vault_id').eq('id', B.id).single()
    expect(b?.square_webhook_key_vault_id).toBeNull()
  })

  it('rejects a token Square refuses and changes nothing', async () => {
    lookup.fn.mockResolvedValue({ ok: false, reason: 'rejected', message: 'Square rejected this access token for the sandbox environment.' })
    const res = await connectSquareCredentials(A.id, form('bad-token'))
    expect(res.errors?._form?.[0]).toMatch(/rejected/)
    expect(await merchantOf(A.id)).toBe('MA' + suffix)
    const { data } = await db.rpc('get_tenant_square_credentials_internal', { p_tenant_id: A.id })
    expect(data?.[0]?.access_token).toBe('tok-' + suffix)
  })

  it('refuses a Square account already connected to another tenant', async () => {
    await db.from('tenants').update({ square_merchant_id: 'MB' + suffix }).eq('id', B.id)
    lookup.fn.mockResolvedValue({ ok: true, merchantId: 'MB' + suffix })
    const res = await connectSquareCredentials(A.id, form())
    expect(res.errors?._form?.[0]).toMatch(/another tenant/)
    expect(await merchantOf(A.id)).toBe('MA' + suffix)
    await db.from('tenants').update({ square_merchant_id: null }).eq('id', B.id)
  })

  it("does not let tenant A's platform admin change tenant B", async () => {
    lookup.fn.mockResolvedValue({ ok: true, merchantId: 'MX' + suffix })
    const res = await connectSquareCredentials(B.id, form())
    expect(res.errors?._form).toEqual(['Unauthorized'])
    expect(lookup.fn).not.toHaveBeenCalled()
    expect(await merchantOf(B.id)).toBeNull()
  })

  it('refuses a user who is not a platform admin', async () => {
    setTestCookies(Object.fromEntries(B.sessionCookies.map((c) => [c.name, c.value])))
    const res = await connectSquareCredentials(B.id, form())
    expect(res.errors?._form).toEqual(['Unauthorized'])
    expect(await merchantOf(B.id)).toBeNull()
  })
})

describe('Square credential functions are server-only (MOK-256)', () => {
  const fns: Array<[string, Record<string, unknown>]> = [
    ['get_tenant_square_credentials_internal', { p_tenant_id: '00000000-0000-0000-0000-000000000001' }],
    ['get_tenant_square_credentials', { p_tenant_id: '00000000-0000-0000-0000-000000000001' }],
    ['get_square_credentials_for_oauth', { p_tenant_id: '00000000-0000-0000-0000-000000000001' }],
    ['store_square_credentials_internal', { p_tenant_id: '00000000-0000-0000-0000-000000000001', p_environment: 'sandbox', p_access_token: 'x', p_refresh_token: 'x', p_merchant_id: 'x', p_expires_at: '2099-01-01T00:00:00Z' }],
    ['store_square_credentials', { p_tenant_id: '00000000-0000-0000-0000-000000000001', p_environment: 'sandbox', p_access_token: 'x', p_refresh_token: 'x', p_merchant_id: 'x', p_expires_at: '2099-01-01T00:00:00Z' }],
    ['store_square_webhook_key_internal', { p_tenant_id: '00000000-0000-0000-0000-000000000001', p_webhook_signature_key: 'x' }],
    ['set_tenant_square_credentials', { p_tenant_id: '00000000-0000-0000-0000-000000000001', p_access_token: 'x', p_webhook_signature_key: 'x' }],
  ]

  it('refuses anonymous and signed-in callers', async () => {
    const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } })
    const signedIn = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } })
    const { error: signInErr } = await signedIn.auth.signInWithPassword({ email: A.adminEmail, password: A.adminPassword })
    expect(signInErr).toBeNull()

    for (const [fn, params] of fns) {
      for (const [who, c] of [['anon', anon], ['signed-in', signedIn]] as const) {
        const { error } = await c.rpc(fn, params)
        expect(error, `${who} ${fn}`).not.toBeNull()
        expect(error?.code, `${who} ${fn}`).toBe('42501')
      }
    }
  })
})
