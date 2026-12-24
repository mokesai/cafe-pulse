import { describe, expect, it } from 'vitest'
import { packSizeOf, pickSingleSibling, receivedQuantity, type ReceivingRow } from '../receiving-target'

const row = (over: Partial<ReceivingRow> & { id: string }): ReceivingRow => ({
  pack_size: 1,
  square_item_id: null,
  square_variation_id: null,
  unit_cost: 1,
  created_at: '2026-01-01',
  ...over,
})

describe('packSizeOf', () => {
  it('treats null, 0 and 1 as singles', () => {
    expect(packSizeOf({ pack_size: null })).toBe(1)
    expect(packSizeOf({ pack_size: 0 })).toBe(1)
    expect(packSizeOf({ pack_size: 1 })).toBe(1)
    expect(packSizeOf({ pack_size: 4 })).toBe(4)
  })
})

describe('receivedQuantity', () => {
  it('pack row moved to its single: packs expand to pieces, pieces stay pieces', () => {
    expect(receivedQuantity(3, 'pack', 4, true)).toBe(12)
    expect(receivedQuantity(12, 'piece', 4, true)).toBe(12)
  })

  it('pack row with no single: counted in packs on both paths', () => {
    expect(receivedQuantity(3, 'pack', 4, false)).toBe(3)
    expect(receivedQuantity(12, 'piece', 4, false)).toBe(3)
    expect(receivedQuantity(50, 'piece', 100, false)).toBe(0.5)
  })

  it('single row: unchanged either way', () => {
    expect(receivedQuantity(7, 'pack', 1, false)).toBe(7)
    expect(receivedQuantity(7, 'piece', 1, false)).toBe(7)
  })

  it('invoice and PO agree for the same delivery', () => {
    // 2 cases of 24, with and without a single sibling
    for (const toSingle of [true, false]) {
      expect(receivedQuantity(2, 'pack', 24, toSingle)).toBe(receivedQuantity(48, 'piece', 24, toSingle))
    }
  })

  it('non-finite quantity adds nothing', () => {
    expect(receivedQuantity(Number.NaN, 'pack', 4, true)).toBe(0)
  })
})

describe('pickSingleSibling', () => {
  const pack = row({ id: 'pack', pack_size: 4, square_item_id: 'ITEM', square_variation_id: 'VAR' })

  it('returns null for a single row', () => {
    expect(pickSingleSibling(row({ id: 's', square_item_id: 'ITEM' }), [row({ id: 'x', square_item_id: 'ITEM' })])).toBeNull()
  })

  it('prefers the variation id over the item id', () => {
    const byItem = row({ id: 'by-item', square_item_id: 'ITEM', square_variation_id: 'OTHER' })
    const byVar = row({ id: 'by-var', square_item_id: 'ITEM2', square_variation_id: 'VAR', created_at: '2026-06-01' })
    expect(pickSingleSibling(pack, [byItem, byVar])?.id).toBe('by-var')
  })

  it('falls back to the item id', () => {
    const byItem = row({ id: 'by-item', square_item_id: 'ITEM' })
    expect(pickSingleSibling(pack, [byItem])?.id).toBe('by-item')
  })

  it('ignores other pack rows and the row itself', () => {
    const otherPack = row({ id: 'p2', pack_size: 12, square_item_id: 'ITEM' })
    expect(pickSingleSibling(pack, [pack, otherPack])).toBeNull()
  })

  it('picks the oldest when several singles match', () => {
    const newer = row({ id: 'b', square_variation_id: 'VAR', created_at: '2026-05-01' })
    const older = row({ id: 'a', square_variation_id: 'VAR', created_at: '2026-02-01' })
    expect(pickSingleSibling(pack, [newer, older])?.id).toBe('a')
  })
})
