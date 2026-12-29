import { describe, it, expect } from 'vitest'
import { describeOp, parseVariationPlan } from '../variation-changes'

const sellables = [
  { id: 'tall', name: 'Latte - Tall' },
  { id: 'grande', name: 'Latte - Grande' },
  { id: 'venti', name: 'Latte - Venti' },
]
const ctx = {
  sellables,
  allowedItemIds: new Set(['milk', 'beans', 'cupG', 'cupV', 'cupT']),
  baseItemIds: new Set(['milk', 'beans', 'cupG']),
}

describe('parseVariationPlan', () => {
  it('keeps valid swaps, scales and additions for each variation', () => {
    const { plan, dropped } = parseVariationPlan(
      {
        base_variation_id: 'grande',
        variations: [
          {
            variation_id: 'venti',
            changes: [
              { op: 'replace', target_inventory_item_id: 'cupG', new_inventory_item_id: 'cupV' },
              { op: 'multiplier', target_inventory_item_id: 'milk', multiplier: 1.33 },
              { op: 'add', new_inventory_item_id: 'beans', quantity: 9, unit: 'G' },
            ],
          },
          { variation_id: 'tall', changes: [{ op: 'multiplier', target_inventory_item_id: 'milk', multiplier: '0.75' }] },
        ],
      },
      ctx,
    )
    expect(dropped).toEqual([])
    expect(plan.base_sellable_id).toBe('grande')
    expect(plan.variations.map(v => v.sellable_id)).toEqual(['venti', 'tall'])
    expect(plan.variations[0].ops).toHaveLength(3)
    expect(plan.variations[0].ops[2]).toMatchObject({ op_type: 'add', new_inventory_item_id: 'beans', qty: 9, unit: 'g' })
    expect(plan.variations[1].ops[0].multiplier).toBe(0.75)
  })

  it('drops unknown items, targets outside the base, bad scales and unknown variations, with a reason', () => {
    const { plan, dropped } = parseVariationPlan(
      {
        base_variation_id: 'grande',
        variations: [
          { variation_id: 'venti', changes: [{ op: 'replace', target_inventory_item_id: 'cupG', new_inventory_item_id: 'made-up' }] },
          { variation_id: 'tall', changes: [{ op: 'remove', target_inventory_item_id: 'cupT' }] },
          { variation_id: 'tall', changes: [{ op: 'multiplier', multiplier: 50 }] },
          { variation_id: 'other-product', changes: [{ op: 'multiplier', multiplier: 2 }] },
          { variation_id: 'grande', changes: [{ op: 'multiplier', multiplier: 2 }] },
        ],
      },
      ctx,
    )
    expect(plan.variations).toEqual([])
    expect(dropped).toHaveLength(3)
    expect(dropped.join(' ')).toMatch(/unknown item/)
    expect(dropped.join(' ')).toMatch(/not in the base recipe/)
    expect(dropped.join(' ')).toMatch(/unknown variation/)
  })

  it('treats a multi-pack as a whole-recipe multiplier', () => {
    const { plan } = parseVariationPlan(
      { variations: [{ variation_id: 'venti', changes: [{ op: 'multiplier', target_inventory_item_id: null, multiplier: 6 }] }] },
      ctx,
    )
    expect(plan.variations[0].ops[0]).toMatchObject({ op_type: 'multiplier', target_inventory_item_id: null, multiplier: 6 })
  })
})

describe('describeOp', () => {
  const names: Record<string, string> = { milk: 'Whole milk', cupG: 'Grande cup', cupV: 'Venti cup', beans: 'Espresso beans' }
  const nameOf = (id: string | null) => (id ? names[id] ?? 'item' : 'item')
  it('writes each change in plain words', () => {
    expect(describeOp({ op_type: 'replace', target_inventory_item_id: 'cupG', new_inventory_item_id: 'cupV', qty: null, unit: null, multiplier: null }, nameOf)).toBe('Grande cup → Venti cup')
    expect(describeOp({ op_type: 'multiplier', target_inventory_item_id: 'milk', new_inventory_item_id: null, qty: null, unit: null, multiplier: 1.333333 }, nameOf)).toBe('Whole milk × 1.333')
    expect(describeOp({ op_type: 'multiplier', target_inventory_item_id: null, new_inventory_item_id: null, qty: null, unit: null, multiplier: 6 }, nameOf)).toBe('everything × 6')
    expect(describeOp({ op_type: 'add', target_inventory_item_id: null, new_inventory_item_id: 'beans', qty: 9, unit: 'g', multiplier: null }, nameOf)).toBe('+ 9 g Espresso beans')
    expect(describeOp({ op_type: 'remove', target_inventory_item_id: 'milk', new_inventory_item_id: null, qty: null, unit: null, multiplier: null }, nameOf)).toBe('no Whole milk')
  })
})
