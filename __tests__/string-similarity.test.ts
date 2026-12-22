/**
 * MOK-265: our compareTwoStrings replaces the `string-similarity` package.
 *
 * EXPECTED holds the package's own scores (string-similarity 4.0.4), recorded
 * before it was removed. Invoice matching compares these scores against
 * thresholds, so both helpers must return exactly the same numbers.
 */
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { compareTwoStrings as appCompare } from '@/lib/matching/string-similarity'

const require = createRequire(import.meta.url)
const { compareTwoStrings: scriptsCompare } = require('../scripts/utils/string-similarity.js') as {
  compareTwoStrings: (a: string, b: string) => number
}

// [first, second, score from string-similarity 4.0.4]
const EXPECTED: Array<[string, string, number]> = [
  ["", "", 1],
  ["a", "a", 1],
  ["a", "b", 0],
  ["a", "", 0],
  ["ab", "ab", 1],
  ["ab", "ba", 0],
  ["  ", "   ", 1],
  ["a b", "ab", 1],
  ["aaaa", "aa", 0.5],
  ["aa", "aaaa", 0.5],
  ["aaa", "aaaaa", 0.6666666666666666],
  ["Coffee Beans", "coffee beans", 0.7],
  ["coffee beans", "coffee bean", 0.9473684210526315],
  ["coffee beans", "tea bags", 0.125],
  ["whole milk 1 gal", "whole milk gallon", 0.7692307692307693],
  ["oat milk barista", "oat milk", 0.631578947368421],
  ["croissant 4pk", "butter croissant", 0.64],
  ["espresso beans 5lb", "espresso bean 5 lb", 0.896551724137931],
  ["cups 12oz hot", "lids 12oz", 0.47058823529411764],
  ["vanilla syrup", "caramel sauce", 0],
  ["bluepoint bakery muffin", "aspen bakery muffin", 0.6111111111111112],
  ["french", "quebec", 0],
  ["france", "france", 1],
  ["fRaNce", "france", 0.2],
  ["healed", "sealed", 0.8],
  ["web applications", "applications of the web", 0.7878787878787878],
  ["this will have a typo somewhere", "this will huve a typo somewhere", 0.92],
  ["Olive-green table for sale, in extremely good condition.", "For sale: table in very good  condition, olive green in colour.", 0.6060606060606061],
  ["Olive-green table for sale, in extremely good condition.", "For sale: green Subaru Impreza, 210,000 miles", 0.2558139534883721],
  ["Olive-green table for sale, in extremely good condition.", "Wanted: mountain bike with at least 21 gears.", 0.1411764705882353],
  ["café latte", "cafe latte", 0.75],
  ["🙂🙂🙂", "🙂🙂", 0.75],
  ["漢字テスト", "漢字", 0.4],
]

describe.each([
  ['src/lib/matching/string-similarity.ts', appCompare],
  ['scripts/utils/string-similarity.js', scriptsCompare],
])('compareTwoStrings (%s)', (_name, compare) => {
  it.each(EXPECTED)('%j vs %j scores %d, as the package did', (first, second, score) => {
    expect(compare(first, second)).toBe(score)
  })

  it('is symmetric for the recorded pairs', () => {
    for (const [first, second] of EXPECTED) {
      expect(compare(second, first)).toBe(compare(first, second))
    }
  })
})

describe('the two copies', () => {
  it('agree on generated strings', () => {
    const letters = 'abcab ABC-1é🙂'
    // Fixed-seed generator (Park–Miller), so every run tests the same strings.
    let seed = 42
    const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647
    const word = () => Array.from({ length: Math.floor(next() * 20) }, () => letters[Math.floor(next() * letters.length)]).join('')
    for (let i = 0; i < 5000; i++) {
      const first = word()
      const second = word()
      expect(scriptsCompare(first, second)).toBe(appCompare(first, second))
    }
  })
})
