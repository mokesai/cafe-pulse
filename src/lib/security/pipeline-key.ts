import { createHash, timingSafeEqual } from 'node:crypto'

const sha256 = (value: string) => createHash('sha256').update(value).digest()

/**
 * Whether a request's X-Pipeline-Service-Key matches PIPELINE_SERVICE_KEY, the
 * secret shared with the invoice-pipeline edge function. False if it isn't configured.
 */
export function isValidPipelineKey(key: string): boolean {
  const expected = process.env.PIPELINE_SERVICE_KEY
  if (!expected) {
    console.error('[pipeline-key] PIPELINE_SERVICE_KEY is not set; rejecting pipeline request')
    return false
  }
  // Hashing gives timingSafeEqual the equal lengths it needs.
  return timingSafeEqual(sha256(key), sha256(expected))
}
