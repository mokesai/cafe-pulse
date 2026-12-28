import { describe, expect, it } from 'vitest'

import { checkRecipeLines } from '../recipe-lines'
import type { InventoryInfo } from '../recipe-resolver'

const row = (id: string, name: string, over: Partial<InventoryInfo> = {}) => ({
  id, item_name: name, unit_cost: 1, unit_type: 'each' as const, pack_size: 1,
  square_item_id: null, square_variation_id: null, content_qty: null, content_unit: null, ...over,
})

const stock = new Map([
  ['beans', row('beans', 'Espresso beans', { unit_type: 'lb' })],
  ['milk', row('milk', 'Milk', { unit_type: 'gallon' })],
  ['vanilla', row('vanilla', 'Vanilla syrup 750ml', { content_qty: 750, content_unit: 'ml' })],
  ['cup', row('cup', '12oz cup')],
])

describe('checkRecipeLines (MOK-180)', () => {
  it('accepts a latte: 18 g beans, 8 oz milk, 0.75 oz vanilla, 1 cup', () => {
    const r = checkRecipeLines([
      { inventory_item_id: 'beans', qty: 18, unit: 'g' },
      { inventory_item_id: 'milk', qty: 8, unit: 'oz', loss_pct: 5 },
      { inventory_item_id: 'vanilla', quantity: 0.75, unit: 'oz' },
      { inventory_item_id: 'cup', qty: 1, unit: 'each' },
    ], stock)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.lines.map(l => l.loss_pct)).toEqual([0, 5, 0, 0])
  })

  it('refuses unknown units, other tenants\' items, duplicates and bad numbers', () => {
    const r = checkRecipeLines([
      { inventory_item_id: 'beans', qty: 2, unit: 'shots' },
      { inventory_item_id: 'someone-elses', qty: 1, unit: 'each' },
      { inventory_item_id: 'milk', qty: 0, unit: 'oz' },
      { inventory_item_id: 'cup', qty: 1, unit: 'each', loss_pct: 150 },
      { inventory_item_id: 'cup', qty: 1, unit: 'each' },
    ], stock)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors).toHaveLength(5)
  })

  it('refuses oz from bottles with no size, and says how to fix it', () => {
    const noSize = new Map([['syrup', row('syrup', 'Caramel syrup 1L')]])
    const r = checkRecipeLines([{ inventory_item_id: 'syrup', qty: 0.5, unit: 'oz' }], noSize)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors[0]).toMatch(/size per unit/)
  })

  it('refuses an empty recipe', () => {
    expect(checkRecipeLines([], stock).ok).toBe(false)
  })
})
