import { describe, expect, it } from 'vitest'
import { orderPackPairs, type PackOrderRow } from '../pack-pair-order'

const row = (id: string, square: string | null, pack = 1, variant = false): PackOrderRow => ({
  id,
  square_item_id: square,
  pack_size: pack,
  is_packaged_variant: variant,
})

const ids = (rows: Array<{ id: string; isChild: boolean }>) => rows.map((r) => (r.isChild ? `  ${r.id}` : r.id))

describe('orderPackPairs', () => {
  it('moves each paired pack row directly under its single row', () => {
    // As sorted by name: the pack row ("…, 2000ct") comes later than unrelated rows.
    const rows = [
      row('bagasse', 'BAG'),
      row('karat-single', 'KARAT'),
      row('hefty', 'HEFTY'),
      row('karat-pack', 'KARAT', 2000, true),
      row('bagasse-pack', 'BAG', 500, true),
    ]
    expect(ids(orderPackPairs(rows))).toEqual(['bagasse', '  bagasse-pack', 'karat-single', '  karat-pack', 'hefty'])
  })

  it('puts several packs of one item under it, smallest first', () => {
    const rows = [row('croissant-12', 'C', 12, true), row('croissant', 'C'), row('croissant-4', 'C', 4, true)]
    expect(ids(orderPackPairs(rows))).toEqual(['croissant', '  croissant-4', '  croissant-12'])
  })

  it('leaves a pack row in place when its single row is not in the list', () => {
    const rows = [row('a', 'A'), row('karat-pack', 'KARAT', 2000, true), row('z', 'Z')]
    expect(ids(orderPackPairs(rows))).toEqual(['a', 'karat-pack', 'z'])
  })

  it('leaves unpaired pack rows and rows with no Square id alone', () => {
    const rows = [row('lids-100', 'LIDS', 100, false), row('manual', null), row('cups', 'CUPS')]
    expect(ids(orderPackPairs(rows))).toEqual(['lids-100', 'manual', 'cups'])
  })

  it('keeps every row exactly once', () => {
    const rows = [row('s', 'S'), row('p1', 'S', 2, true), row('p2', 'S', 3, true), row('x', 'X')]
    const out = orderPackPairs(rows)
    expect(out).toHaveLength(rows.length)
    expect(new Set(out.map((r) => r.id)).size).toBe(rows.length)
  })
})
