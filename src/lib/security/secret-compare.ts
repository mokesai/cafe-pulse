import { createHash, timingSafeEqual } from 'node:crypto'

const sha256 = (value: string) => createHash('sha256').update(value).digest()

/**
 * Constant-time comparison of a provided secret with the expected one.
 * False when either is missing. Hashing gives timingSafeEqual the equal
 * lengths it needs.
 */
export function secretsMatch(provided: string | null | undefined, expected: string | null | undefined): boolean {
  if (!provided || !expected) return false
  return timingSafeEqual(sha256(provided), sha256(expected))
}
