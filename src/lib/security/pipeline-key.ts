import { secretsMatch } from './secret-compare'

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
  return secretsMatch(key, expected)
}
