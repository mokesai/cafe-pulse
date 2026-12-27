import { describe, it, expect, vi } from 'vitest'
import { fetchMerchantId, squareBaseUrl } from '../merchant'

const json = (status: number, body: unknown) =>
  vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }))

describe('fetchMerchantId', () => {
  it('returns the merchant id and calls the right host', async () => {
    const f = json(200, { merchant: { id: 'M123' } })
    expect(await fetchMerchantId('tok', 'sandbox', f)).toEqual({ ok: true, merchantId: 'M123' })
    expect(f.mock.calls[0][0]).toBe('https://connect.squareupsandbox.com/v2/merchants/me')
    expect(f.mock.calls[0][1].headers.Authorization).toBe('Bearer tok')
  })

  it('uses the production host for production', () => {
    expect(squareBaseUrl('production')).toBe('https://connect.squareup.com')
  })

  it('reports a rejected token on 401', async () => {
    const r = await fetchMerchantId('bad', 'production', json(401, {}))
    expect(r).toMatchObject({ ok: false, reason: 'rejected' })
  })

  it('reports Square unavailable on 500 and on network errors', async () => {
    expect(await fetchMerchantId('t', 'sandbox', json(500, {}))).toMatchObject({ ok: false, reason: 'unavailable' })
    const boom = vi.fn().mockRejectedValue(new Error('net'))
    expect(await fetchMerchantId('t', 'sandbox', boom)).toMatchObject({ ok: false, reason: 'unavailable' })
  })

  it('refuses a missing or placeholder merchant id', async () => {
    expect(await fetchMerchantId('t', 'sandbox', json(200, {}))).toMatchObject({ ok: false })
    expect(await fetchMerchantId('t', 'sandbox', json(200, { merchant: { id: 'manual-entry' } }))).toMatchObject({ ok: false })
  })

  it('never puts the token in the message', async () => {
    const r = await fetchMerchantId('SECRET-TOKEN', 'sandbox', json(401, {}))
    expect(JSON.stringify(r)).not.toContain('SECRET-TOKEN')
  })
})
