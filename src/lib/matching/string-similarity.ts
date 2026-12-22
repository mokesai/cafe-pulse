/**
 * How alike two strings are, from 0 (nothing in common) to 1 (identical).
 *
 * Sørensen–Dice coefficient over pairs of adjacent characters, ignoring
 * whitespace and case-sensitive. Gives the same scores as
 * `compareTwoStrings` from the `string-similarity` package it replaces
 * (MOK-265), so matching thresholds keep their meaning.
 *
 * `scripts/utils/string-similarity.js` is the CommonJS copy used by the
 * Node scripts; the unit test checks both against the same expected scores.
 */
export function compareTwoStrings(first: string, second: string): number {
  const a = first.replace(/\s+/g, '')
  const b = second.replace(/\s+/g, '')

  if (a === b) return 1 // identical, including both empty
  if (a.length < 2 || b.length < 2) return 0 // no character pairs to compare

  // Count each pair in the first string; a repeated pair can match repeatedly.
  const pairs = new Map<string, number>()
  for (let i = 0; i < a.length - 1; i++) {
    const pair = a.slice(i, i + 2)
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1)
  }

  let shared = 0
  for (let i = 0; i < b.length - 1; i++) {
    const pair = b.slice(i, i + 2)
    const count = pairs.get(pair) ?? 0
    if (count > 0) {
      pairs.set(pair, count - 1)
      shared++
    }
  }

  return (2 * shared) / (a.length + b.length - 2)
}
