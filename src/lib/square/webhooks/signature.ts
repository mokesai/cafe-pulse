import { createHmac } from 'node:crypto'

import { secretsMatch } from '@/lib/security/secret-compare'

/** Header Square puts the HMAC-SHA256 signature in. */
export const SQUARE_SIGNATURE_HEADER = 'x-square-hmacsha256-signature'

/**
 * Square signs `notificationUrl + rawBody` with the subscription's signature
 * key (HMAC-SHA256, base64). The URL must be exactly the one registered with
 * Square, so callers pass every URL the request could have been sent to.
 * Same scheme as WebhooksHelper.verifySignature in the square SDK.
 */
export function isValidSquareSignature(opts: {
  rawBody: string
  signature: string | null
  signatureKey: string
  notificationUrls: string[]
}): boolean {
  const { rawBody, signature, signatureKey, notificationUrls } = opts
  if (!signature || !signatureKey) return false
  return notificationUrls.some((url) => {
    const expected = createHmac('sha256', signatureKey).update(url + rawBody).digest('base64')
    return secretsMatch(signature, expected)
  })
}

/**
 * URLs Square may have signed for a request to `path`: the configured public
 * base URL (SQUARE_WEBHOOK_BASE_URL, else NEXT_PUBLIC_SITE_URL), and the URL
 * the request arrived on (for tenant subdomains). An attacker can choose the
 * arrival URL, but without the key they still can't produce a valid signature.
 */
export function candidateNotificationUrls(request: Request, path: string): string[] {
  const urls = new Set<string>()
  const base = process.env.SQUARE_WEBHOOK_BASE_URL || process.env.NEXT_PUBLIC_SITE_URL
  if (base) urls.add(base.replace(/\/+$/, '') + path)

  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host')
  if (host) {
    const proto = request.headers.get('x-forwarded-proto') ?? new URL(request.url).protocol.replace(':', '')
    urls.add(`${proto}://${host}${path}`)
  } else {
    urls.add(new URL(path, request.url).toString())
  }
  return [...urls]
}
