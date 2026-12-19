import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'

import { secretsMatch } from '@/lib/security/secret-compare'
import { retryDelayMinutes } from './queue'
import { candidateNotificationUrls, isValidSquareSignature } from './signature'

const KEY = 'test-signature-key'
const URL_ = 'https://cafepulse.org/api/webhooks/square/catalog'
const BODY = JSON.stringify({ event_id: 'e1', type: 'catalog.version.updated', merchant_id: 'M1' })

// Same computation as WebhooksHelper.verifySignature in the square SDK.
const sign = (url: string, body: string, key = KEY) => createHmac('sha256', key).update(url + body).digest('base64')

describe('isValidSquareSignature', () => {
  it('accepts a signature made the way Square makes it', () => {
    expect(isValidSquareSignature({ rawBody: BODY, signature: sign(URL_, BODY), signatureKey: KEY, notificationUrls: [URL_] })).toBe(true)
  })

  it('accepts when any candidate URL matches', () => {
    const other = 'https://bigcafe.cafepulse.org/api/webhooks/square/catalog'
    expect(isValidSquareSignature({ rawBody: BODY, signature: sign(other, BODY), signatureKey: KEY, notificationUrls: [URL_, other] })).toBe(true)
  })

  it('rejects a changed body', () => {
    expect(isValidSquareSignature({ rawBody: BODY + ' ', signature: sign(URL_, BODY), signatureKey: KEY, notificationUrls: [URL_] })).toBe(false)
  })

  it('rejects a signature made with another key', () => {
    expect(isValidSquareSignature({ rawBody: BODY, signature: sign(URL_, BODY, 'other'), signatureKey: KEY, notificationUrls: [URL_] })).toBe(false)
  })

  it('rejects a signature for another URL', () => {
    expect(isValidSquareSignature({ rawBody: BODY, signature: sign('https://evil.example/x', BODY), signatureKey: KEY, notificationUrls: [URL_] })).toBe(false)
  })

  it('rejects a missing signature or key', () => {
    expect(isValidSquareSignature({ rawBody: BODY, signature: null, signatureKey: KEY, notificationUrls: [URL_] })).toBe(false)
    expect(isValidSquareSignature({ rawBody: BODY, signature: sign(URL_, BODY), signatureKey: '', notificationUrls: [URL_] })).toBe(false)
  })

  it('rejects the old format with a sha256= prefix', () => {
    expect(isValidSquareSignature({ rawBody: BODY, signature: `sha256=${sign(URL_, BODY)}`, signatureKey: KEY, notificationUrls: [URL_] })).toBe(false)
  })
})

describe('candidateNotificationUrls', () => {
  const saved = { ...process.env }
  afterEach(() => {
    process.env = { ...saved }
  })

  it('includes the configured base URL and the arrival URL', () => {
    process.env.SQUARE_WEBHOOK_BASE_URL = 'https://cafepulse.org/'
    const req = new Request('http://internal/api/webhooks/square/catalog', {
      headers: { 'x-forwarded-host': 'bigcafe.cafepulse.org', 'x-forwarded-proto': 'https' },
    })
    expect(candidateNotificationUrls(req, '/api/webhooks/square/catalog')).toEqual([
      'https://cafepulse.org/api/webhooks/square/catalog',
      'https://bigcafe.cafepulse.org/api/webhooks/square/catalog',
    ])
  })
})

describe('retryDelayMinutes', () => {
  it('doubles from 1 minute and caps at 60', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 10].map(retryDelayMinutes)).toEqual([1, 2, 4, 8, 16, 32, 60, 60])
  })
})

describe('secretsMatch', () => {
  it('matches equal secrets only, and never empty ones', () => {
    expect(secretsMatch('abc', 'abc')).toBe(true)
    expect(secretsMatch('abc', 'abd')).toBe(false)
    expect(secretsMatch('', '')).toBe(false)
    expect(secretsMatch(null, 'abc')).toBe(false)
    expect(secretsMatch('abc', undefined)).toBe(false)
  })
})
