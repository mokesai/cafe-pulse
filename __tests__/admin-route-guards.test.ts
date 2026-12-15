import { readdirSync } from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// No session, and no way to reach a database or the network: a handler that gets
// past its guard fails here instead of doing anything.
vi.mock('@/lib/supabase/server', () => {
  const unreachable = () => {
    throw new Error('Handler ran without a valid session')
  }
  return {
    createClient: async () => ({
      auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    }),
    createServiceClient: unreachable,
    createTenantClient: unreachable,
    createCurrentTenantClient: unreachable,
  }
})
vi.mock('@/lib/security/rate-limiter', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/security/rate-limiter')>()
  return { ...original, rateLimiters: { ...original.rateLimiters, admin: () => ({ success: true }) } }
})

const ADMIN_API = path.resolve(__dirname, '../src/app/api/admin')
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

// Handlers that do not use the admin session guard. Add to this list only with a reason.
const EXCEPTIONS: Record<string, string> = {
  'GET inventory/bulk-upload': 'static API documentation',
  'GET inventory/hybrid-sync': 'static API documentation',
  'GET inventory/push-to-square': 'static API documentation',
  'GET inventory/sync-square': 'static API documentation',
  'GET inventory/sync-status': 'static API documentation',
  'GET square/menu-sync': 'static API documentation',
  'GET check-role': 'does its own user lookup',
  'POST check-role': 'does its own user lookup',
  'GET invoices/[id]/get-file-base64': 'called by the pipeline, not by a signed-in admin',
}

const routes = readdirSync(ADMIN_API, { recursive: true, encoding: 'utf8' })
  .filter((file) => path.basename(file) === 'route.ts')
  .sort()

describe('admin API routes reject requests without a session', () => {
  beforeAll(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:1')
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'test')
    vi.stubEnv('SUPABASE_SECRET_KEY', 'test')
    vi.stubEnv('OPENAI_API_KEY', 'test')
    vi.stubEnv('RESEND_API_KEY', 'test')
    vi.stubGlobal('fetch', async () => {
      throw new Error('Network is disabled in this test')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it('finds the admin routes', () => {
    expect(routes.length).toBeGreaterThan(50)
  })

  it.each(routes)('%s', async (file) => {
    const handlers = await import(path.join(ADMIN_API, file))
    const statuses: Record<string, number> = {}

    for (const method of METHODS) {
      const key = `${method} ${path.dirname(file)}`
      if (typeof handlers[method] !== 'function' || key in EXCEPTIONS) continue

      const url = 'http://localhost:3000/api/admin/test'
      const request = new NextRequest(url, {
        method,
        headers: { host: 'localhost:3000', origin: 'http://localhost:3000' },
        ...(method === 'GET' ? {} : { body: '{}' }),
      })
      const params = new Proxy({}, { get: (_, p) => (p === 'then' ? undefined : 'test-id') })
      const response: Response = await handlers[method](request, { params: Promise.resolve(params) })
      statuses[key] = response.status
    }

    expect(statuses).toEqual(Object.fromEntries(Object.keys(statuses).map((key) => [key, 401])))
  }, 30_000)
})
