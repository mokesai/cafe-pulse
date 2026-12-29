import { describe, it, expect } from 'vitest'
import {
  assertEnoughInventory,
  coreCandidateCount,
  InsufficientInventoryError,
  inventoryFingerprint,
  selectCandidatesForProduct,
} from '../draft-inputs'

const item = (id: string, item_name: string, item_type: string | null, extra: Record<string, unknown> = {}) => ({
  id,
  item_name,
  item_type,
  unit_type: 'each',
  content_qty: null as number | null,
  content_unit: null as string | null,
  ...extra,
})

describe('minimum inventory', () => {
  it('counts ingredients and supplies, not prepackaged items', () => {
    const rows = [item('1', 'Milk', 'ingredient'), item('2', 'Cup', 'supply'), item('3', 'Water', 'prepackaged'), item('4', 'Beans', null, { is_ingredient: true })]
    expect(coreCandidateCount(rows)).toBe(3)
  })

  it('refuses fewer than 5', () => {
    const four = ['a', 'b', 'c', 'd'].map(n => item(n, n, 'ingredient'))
    expect(() => assertEnoughInventory(four)).toThrow(InsufficientInventoryError)
    expect(() => assertEnoughInventory([...four, item('e', 'e', 'supply')])).not.toThrow()
  })
})

describe('selectCandidatesForProduct', () => {
  const rows = [
    item('w', 'Bottled Water', 'prepackaged'),
    item('c', 'Butter Croissant', 'prepackaged'),
    item('cup', '12oz Cup', 'supply'),
    item('m', 'Whole Milk', 'ingredient'),
  ]

  it('puts ingredients first, then supplies, then matching prepackaged items', () => {
    const picked = selectCandidatesForProduct(rows, { name: 'Ham Croissant Sandwich', category: 'Food' })
    expect(picked.map(r => r.id)).toEqual(['m', 'cup', 'c'])
  })

  it('leaves out prepackaged items that share no word with the product', () => {
    const picked = selectCandidatesForProduct(rows, { name: 'Latte', category: 'Coffee' })
    expect(picked.map(r => r.id)).toEqual(['m', 'cup'])
  })

  it('matches plurals and caps the list', () => {
    const many = Array.from({ length: 200 }, (_, i) => item(`i${i}`, `Ingredient ${i}`, 'ingredient'))
    expect(selectCandidatesForProduct(many, { name: 'X' })).toHaveLength(150)
    const picked = selectCandidatesForProduct([item('p', 'Cake Pops', 'prepackaged')], { name: 'Birthday Cake Pop' })
    expect(picked).toHaveLength(1)
  })
})

describe('inventoryFingerprint', () => {
  const base = [item('1', 'Milk', 'ingredient', { content_qty: '128', content_unit: 'oz' }), item('2', 'Cup', 'supply')]

  it('is the same for the same items in any order, and ignores stock and cost', () => {
    const a = inventoryFingerprint(base)
    const b = inventoryFingerprint([{ ...base[1], current_stock: 5, unit_cost: 9 } as never, { ...base[0], content_qty: 128 }])
    expect(a).toBe(b)
  })

  it('changes when an item is added, renamed or re-typed', () => {
    const a = inventoryFingerprint(base)
    expect(inventoryFingerprint([...base, item('3', 'Sugar', 'ingredient')])).not.toBe(a)
    expect(inventoryFingerprint([{ ...base[0], item_name: 'Oat Milk' }, base[1]])).not.toBe(a)
    expect(inventoryFingerprint([{ ...base[0], unit_type: 'gallon' }, base[1]])).not.toBe(a)
  })
})
