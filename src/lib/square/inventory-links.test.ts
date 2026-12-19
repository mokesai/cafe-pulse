import { describe, it, expect } from 'vitest'
import { deriveSquareLinks, looksLikeSquareId } from './inventory-links'

describe('looksLikeSquareId', () => {
  it('accepts Square catalog ids', () => {
    expect(looksLikeSquareId('7GZTLYBBN4GGWHECKR2HBW2B')).toBe(true)
  })

  it('rejects manual placeholders, empty values and lower-case text', () => {
    expect(looksLikeSquareId('manual-2083cb8f-9349-458b-af6c-5d098ba556e6')).toBe(false)
    expect(looksLikeSquareId('')).toBe(false)
    expect(looksLikeSquareId(null)).toBe(false)
    expect(looksLikeSquareId(undefined)).toBe(false)
    expect(looksLikeSquareId('abc123')).toBe(false)
  })
})

describe('deriveSquareLinks', () => {
  it('maps a variation id to its parent item and itself', () => {
    const links = deriveSquareLinks([
      { id: 'VAR1', type: 'ITEM_VARIATION', item_variation_data: { item_id: 'ITEM1' } },
    ])
    expect(links.get('VAR1')).toEqual({ catalogItemId: 'ITEM1', variationId: 'VAR1' })
  })

  it('maps an item with one variation to that variation', () => {
    const links = deriveSquareLinks([
      { id: 'ITEM1', type: 'ITEM', item_data: { variations: [{ id: 'VAR1' }] } },
    ])
    expect(links.get('ITEM1')).toEqual({ catalogItemId: 'ITEM1', variationId: 'VAR1' })
  })

  it('gives an item with several variations only its item id', () => {
    const links = deriveSquareLinks([
      { id: 'ITEM1', type: 'ITEM', item_data: { variations: [{ id: 'VAR1' }, { id: 'VAR2' }] } },
    ])
    expect(links.get('ITEM1')).toEqual({ catalogItemId: 'ITEM1', variationId: null })
  })

  it('ignores deleted variations when counting', () => {
    const links = deriveSquareLinks([
      {
        id: 'ITEM1',
        type: 'ITEM',
        item_data: { variations: [{ id: 'VAR1' }, { id: 'VAR2', is_deleted: true }] },
      },
    ])
    expect(links.get('ITEM1')).toEqual({ catalogItemId: 'ITEM1', variationId: 'VAR1' })
  })

  it('skips deleted objects and other object types', () => {
    const links = deriveSquareLinks([
      { id: 'VAR1', type: 'ITEM_VARIATION', is_deleted: true, item_variation_data: { item_id: 'ITEM1' } },
      { id: 'CAT1', type: 'CATEGORY' },
      { id: 'VAR2', type: 'ITEM_VARIATION' },
    ])
    expect(links.size).toBe(0)
  })
})
