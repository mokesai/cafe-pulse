import { describe, expect, it } from 'vitest'

import { recipeIngredientRows } from '../ingredient-candidates'

describe('recipeIngredientRows (MOK-180)', () => {
  it('keeps singles, drops a pack whose single exists, keeps a pack with no single, drops prepared', () => {
    const rows = [
      { id: 'cup', item_type: 'supply', pack_size: 1, square_item_id: 'manual-cup' },
      { id: 'cup-case', item_type: 'supply', pack_size: 1000, square_item_id: 'manual-cup' },
      { id: 'clamshell-case', item_type: 'supply', pack_size: 100, square_item_id: 'manual-clam' },
      { id: 'croissant', item_type: 'prepackaged', pack_size: 1, square_item_id: 'X', square_variation_id: 'VAR1' },
      { id: 'croissant-4pk', item_type: 'prepackaged', pack_size: 4, square_item_id: 'X', square_variation_id: 'VAR1' },
      { id: 'latte', item_type: 'prepared', pack_size: 1, square_item_id: 'LATTE' },
    ]
    expect(recipeIngredientRows(rows).map(r => r.id)).toEqual(['cup', 'clamshell-case', 'croissant'])
  })
})
