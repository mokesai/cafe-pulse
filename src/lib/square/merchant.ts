// MOK-256: look up the Square merchant that an access token belongs to.

const SQUARE_VERSION = '2024-12-18'

/** Stored by an older version of the manual-credentials form; never a real merchant id. */
export const PLACEHOLDER_MERCHANT_ID = 'manual-entry'

export type SquareEnvironment = 'sandbox' | 'production'

export type MerchantLookup =
  | { ok: true; merchantId: string }
  | { ok: false; reason: 'rejected' | 'unavailable'; message: string }

export function squareBaseUrl(environment: SquareEnvironment): string {
  return environment === 'production'
    ? 'https://connect.squareup.com'
    : 'https://connect.squareupsandbox.com'
}

/**
 * Calls Square `GET /v2/merchants/me`. Also proves the token works.
 * Never logs or returns the token.
 */
export async function fetchMerchantId(
  accessToken: string,
  environment: SquareEnvironment,
  fetchImpl: typeof fetch = fetch,
): Promise<MerchantLookup> {
  let res: Response
  try {
    res = await fetchImpl(`${squareBaseUrl(environment)}/v2/merchants/me`, {
      headers: {
        'Square-Version': SQUARE_VERSION,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    })
  } catch {
    return { ok: false, reason: 'unavailable', message: 'Could not reach Square. Try again.' }
  }

  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      reason: 'rejected',
      message: `Square rejected this access token for the ${environment} environment.`,
    }
  }
  if (!res.ok) {
    return { ok: false, reason: 'unavailable', message: `Square returned an error (${res.status}). Try again.` }
  }

  const body = (await res.json().catch(() => null)) as { merchant?: { id?: unknown } } | null
  const merchantId = body?.merchant?.id
  if (typeof merchantId !== 'string' || !merchantId || merchantId === PLACEHOLDER_MERCHANT_ID) {
    return { ok: false, reason: 'unavailable', message: 'Square did not return a merchant id.' }
  }
  return { ok: true, merchantId }
}
