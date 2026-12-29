import { describe, expect, it } from 'vitest'
import {
  countFromName,
  MAX_SINGLE_NAME_LENGTH,
  parseAddSingleUnitInput,
  previewSingleUnit,
  suggestSingleName,
} from '../add-single-unit'

describe('parseAddSingleUnitInput', () => {
  it('accepts a full request and trims the name', () => {
    expect(
      parseAddSingleUnitInput({
        pack_size: 2000,
        single_name: '  Karat Paper Bag  ',
        minimum_threshold: 1000,
        reorder_point: 2000,
      })
    ).toEqual({ pack_size: 2000, single_name: 'Karat Paper Bag', minimum_threshold: 1000, reorder_point: 2000 })
  })

  it('treats missing or empty optional fields as null', () => {
    expect(parseAddSingleUnitInput({ single_name: 'Bag', pack_size: '', minimum_threshold: '' })).toEqual({
      pack_size: null,
      single_name: 'Bag',
      minimum_threshold: null,
      reorder_point: null,
    })
  })

  it('accepts numbers sent as strings (form fields)', () => {
    expect(parseAddSingleUnitInput({ single_name: 'Bag', pack_size: '2400', reorder_point: '20' })).toMatchObject({
      pack_size: 2400,
      reorder_point: 20,
    })
  })

  it('refuses pieces per box of 1 or less, or not a number', () => {
    expect(parseAddSingleUnitInput({ single_name: 'Bag', pack_size: 1 })).toEqual({
      error: 'Pieces per box must be more than 1.',
    })
    expect(parseAddSingleUnitInput({ single_name: 'Bag', pack_size: -5 })).toHaveProperty('error')
    expect(parseAddSingleUnitInput({ single_name: 'Bag', pack_size: 'abc' })).toEqual({
      error: 'Pieces per box must be a number.',
    })
  })

  it('requires a name, within the length limit', () => {
    expect(parseAddSingleUnitInput({ pack_size: 2000, single_name: '   ' })).toEqual({
      error: 'Enter a name for the single-unit row.',
    })
    expect(parseAddSingleUnitInput({ pack_size: 2000 })).toHaveProperty('error')
    expect(
      parseAddSingleUnitInput({ pack_size: 2000, single_name: 'x'.repeat(MAX_SINGLE_NAME_LENGTH + 1) })
    ).toHaveProperty('error')
  })

  it('requires whole, non-negative low-stock levels with reorder at least the minimum', () => {
    const base = { pack_size: 2000, single_name: 'Bag' }
    expect(parseAddSingleUnitInput({ ...base, minimum_threshold: -1 })).toEqual({
      error: 'Minimum must be a whole number, 0 or more.',
    })
    expect(parseAddSingleUnitInput({ ...base, reorder_point: 1.5 })).toEqual({
      error: 'Reorder point must be a whole number, 0 or more.',
    })
    expect(parseAddSingleUnitInput({ ...base, minimum_threshold: 100, reorder_point: 50 })).toEqual({
      error: 'Reorder point must be at least the minimum.',
    })
    expect(parseAddSingleUnitInput({ ...base, minimum_threshold: 0, reorder_point: 0 })).not.toHaveProperty('error')
  })

  it('handles a missing or non-object body', () => {
    expect(parseAddSingleUnitInput(null)).toHaveProperty('error')
    expect(parseAddSingleUnitInput('nope')).toHaveProperty('error')
  })
})

describe('previewSingleUnit', () => {
  const karat = { pack_size: 1, unit_cost: 45, package_cost: 45, current_stock: 2, minimum_threshold: 5, reorder_point: 10 }

  it('splits a box-counted row (Karat: 2 boxes of 2000 at $45)', () => {
    expect(previewSingleUnit(karat, 2000)).toEqual({
      packSize: 2000,
      boxPrice: 45,
      pieceCost: 0.0225,
      boxesMoved: 2,
      singleStock: 4000,
      defaultMinimum: 10000,
      defaultReorder: 20000,
      valueBefore: 90,
      valueAfter: 90,
    })
  })

  it('rounds the cost per piece to 4 decimal places, like the database', () => {
    // Hefty Jumbo: $32 / 3000 = 0.010666…
    expect(previewSingleUnit({ pack_size: 1, unit_cost: 32, current_stock: 1 }, 3000).pieceCost).toBe(0.0107)
  })

  it('uses unit_cost as the box price on a pack_size 1 row with no package_cost', () => {
    expect(previewSingleUnit({ pack_size: 1, unit_cost: 18, package_cost: null, current_stock: 3 }, 500)).toMatchObject({
      boxPrice: 18,
      pieceCost: 0.036,
      singleStock: 1500,
    })
  })

  it("keeps an existing pack row's own size and derives its box price from the piece cost", () => {
    // A pack of 100 at $0.04 a piece, no package_cost: the size typed is ignored.
    expect(previewSingleUnit({ pack_size: 100, unit_cost: 0.04, package_cost: null, current_stock: 3 }, 999)).toMatchObject({
      packSize: 100,
      boxPrice: 4,
      pieceCost: 0.04,
      singleStock: 300,
    })
  })

  it('rounds the default low-stock levels like the database ::integer cast', () => {
    const p = previewSingleUnit({ pack_size: 1, unit_cost: 10, minimum_threshold: 5, reorder_point: 10 }, 2.5)
    expect(p.defaultMinimum).toBe(13) // 12.5 rounds up
    expect(p.defaultReorder).toBe(25)
  })

  it('treats missing stock and thresholds as 0', () => {
    expect(previewSingleUnit({ pack_size: 1, unit_cost: 45 }, 2000)).toMatchObject({
      boxesMoved: 0,
      singleStock: 0,
      defaultMinimum: 0,
      defaultReorder: 0,
      valueBefore: 0,
      valueAfter: 0,
    })
  })
})

describe('suggestSingleName and countFromName', () => {
  const cases: Array<[string, number | null, string]> = [
    ['Karat White Paper Bags 4lb, 2000ct', 2000, 'Karat White Paper Bags 4lb'],
    ['Hefty Giant Wrapped Straws, 2,400 ct', 2400, 'Hefty Giant Wrapped Straws'],
    ['Hefty Jumbo Wrapped Straws, 3,000 ct', 3000, 'Hefty Jumbo Wrapped Straws'],
    ['Sugar in the Raw Packets, 500 ct', 500, 'Sugar in the Raw Packets'],
    ['Cups (12 pk)', 12, 'Cups'],
    ['Lids 50 count', 50, 'Lids'],
    ['Paper Bags 4lb', null, 'Paper Bags 4lb'],
    ['Croissant 1 ct', null, 'Croissant'],
  ]

  it.each(cases)('%s → %s pieces, single name "%s"', (name, count, single) => {
    expect(countFromName(name)).toBe(count)
    expect(suggestSingleName(name)).toBe(single)
  })

  it('falls back to the original name when stripping would leave nothing', () => {
    expect(suggestSingleName('500 ct')).toBe('500 ct')
  })
})
