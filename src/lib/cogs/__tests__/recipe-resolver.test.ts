import { describe, expect, it } from 'vitest'

import { buildDepletionMovements, stockRowFor } from '../depletion'
import {
  convertQty,
  resolveEffective,
  resolveSaleLine,
  type InventoryInfo,
  type RecipeData,
} from '../recipe-resolver'

function inv(id: string, over: Partial<InventoryInfo> = {}): InventoryInfo {
  return { id, unit_cost: 1, unit_type: 'each', pack_size: 1, square_item_id: null, square_variation_id: null, ...over }
}

function data(over: Partial<RecipeData> = {}): RecipeData {
  return {
    sellableByVariation: new Map([['VAR_LATTE', { id: 's-latte', product_id: 'p-latte', name: 'Latte' }]]),
    sellableById: new Map([['s-latte', { id: 's-latte', product_id: 'p-latte', name: 'Latte' }]]),
    aliasToSellableId: new Map(),
    recipesByProduct: new Map([
      ['p-latte', [
        { id: 'r-old', effective_from: '2026-01-01T00:00:00Z', effective_to: '2026-06-01T00:00:00Z', yield_qty: 1, yield_unit: 'each' },
        { id: 'r-new', effective_from: '2026-06-01T00:00:00Z', effective_to: null, yield_qty: 1, yield_unit: 'each' },
      ]],
    ]),
    linesByRecipeId: new Map([
      ['r-old', [{ inventory_item_id: 'milk', qty: 8, unit: 'oz', loss_pct: 0 }]],
      ['r-new', [
        { inventory_item_id: 'milk', qty: 10, unit: 'oz', loss_pct: 10 },
        { inventory_item_id: 'cup', qty: 1, unit: 'each', loss_pct: 0 },
      ]],
    ]),
    overridesBySellable: new Map(),
    opsByOverrideId: new Map(),
    modifierOptionBySquareId: new Map([['MOD_EXTRA_MILK', { id: 'mo-milk', name: 'Extra milk' }]]),
    modRecipesByOption: new Map([['mo-milk', [{ id: 'mr-milk', effective_from: '2026-01-01T00:00:00Z', effective_to: null }]]]),
    modLinesByRecipe: new Map([['mr-milk', [{ inventory_item_id: 'milk', qty: 2, unit: 'oz', loss_pct: 0 }]]]),
    inventoryById: new Map([
      ['milk', inv('milk', { unit_type: 'oz', unit_cost: 0.05 })],
      ['cup', inv('cup', { unit_cost: 0.1 })],
    ]),
    ...over,
  }
}

const at = new Date('2026-12-01T12:00:00Z')

describe('recipe resolver (MOK-179)', () => {
  it('converts lb to oz and gallons to ml, and refuses each-to-mass', () => {
    expect(convertQty(2, 'lb', 'oz')).toBe(32)
    expect(convertQty(1, 'gallon', 'ml')).toBeCloseTo(3785.41, 1)
    expect(convertQty(1, 'each', 'oz')).toBeNull()
  })

  it('picks the recipe in effect at the sale time', () => {
    const list = data().recipesByProduct.get('p-latte')
    expect(resolveEffective(list, new Date('2026-03-01T00:00:00Z'))?.id).toBe('r-old')
    expect(resolveEffective(list, at)?.id).toBe('r-new')
    expect(resolveEffective(list, new Date('2025-01-01T00:00:00Z'))).toBeNull()
  })

  it('scales ingredients by quantity sold and loss %, and adds modifier recipes', () => {
    const r = resolveSaleLine(data(), {
      sellableKey: 'VAR_LATTE',
      soldQty: 2,
      modifiers: [{ square_modifier_id: 'MOD_EXTRA_MILK', name: 'Extra milk', quantity: 1 }],
      at,
    })
    expect(r.hasRecipe).toBe(true)
    expect(r.modifiersWithRecipe).toBe(1)
    const milk = r.ingredients.filter(i => i.inventory_item_id === 'milk')
    expect(milk.map(i => i.quantity)).toEqual([22, 4]) // 10oz * 1.1 * 2, then 2oz * 2
    expect(r.ingredients.find(i => i.inventory_item_id === 'cup')?.quantity).toBe(2)
  })

  it('applies a sellable override (oat milk replaces milk)', () => {
    const d = data({
      overridesBySellable: new Map([['s-latte', [{ id: 'o1', effective_from: '2026-01-01T00:00:00Z', effective_to: null }]]]),
      opsByOverrideId: new Map([['o1', [{
        op_type: 'replace', target_inventory_item_id: 'milk', new_inventory_item_id: 'oat',
        qty: null, unit: null, multiplier: null, loss_pct: 0, created_at: '2026-01-01T00:00:00Z',
      }]]]),
    })
    d.inventoryById.set('oat', inv('oat', { unit_type: 'oz' }))
    const r = resolveSaleLine(d, { sellableKey: 'VAR_LATTE', soldQty: 1, modifiers: [], at })
    expect(r.ingredients.map(i => [i.inventory_item_id, i.quantity])).toEqual([['cup', 1], ['oat', 10]])
  })

  it('reports no recipe for a known sellable without one, and nothing for an unknown id', () => {
    const d = data({ recipesByProduct: new Map() })
    const known = resolveSaleLine(d, { sellableKey: 'VAR_LATTE', soldQty: 1, modifiers: [], at })
    expect(known.sellable?.id).toBe('s-latte')
    expect(known.hasRecipe).toBe(false)
    expect(known.ingredients).toEqual([])
    expect(resolveSaleLine(d, { sellableKey: 'NOPE', soldQty: 1, modifiers: [], at }).sellable).toBeNull()
  })

  it('counts an ingredient it cannot convert instead of guessing', () => {
    const d = data()
    d.inventoryById.set('cup', inv('cup', { unit_type: 'oz' })) // recipe says 1 each, stock is in oz
    const r = resolveSaleLine(d, { sellableKey: 'VAR_LATTE', soldQty: 1, modifiers: [], at })
    expect(r.unitConversionIssues).toBe(1)
    expect(r.ingredients.some(i => i.inventory_item_id === 'cup')).toBe(false)
  })
})

describe('depletion movements (MOK-179)', () => {
  it('adds base and modifier use of one ingredient into a single movement', () => {
    const d = data()
    const r = resolveSaleLine(d, {
      sellableKey: 'VAR_LATTE',
      soldQty: 1,
      modifiers: [{ square_modifier_id: 'MOD_EXTRA_MILK', name: null, quantity: 1 }],
      at,
    })
    const moves = buildDepletionMovements(d, r.ingredients, { salesTransactionItemId: 'line-1', orderId: 'O1', lineName: 'Latte' })
    expect(moves).toHaveLength(2)
    expect(moves.find(m => m.inventory_item_id === 'milk')?.quantity).toBe(13) // 11 + 2
  })

  it('moves a pack-row ingredient onto its single row', () => {
    const d = data()
    d.inventoryById.set('croissant-4pk', inv('croissant-4pk', { pack_size: 4, square_variation_id: 'VAR_CROISSANT' }))
    d.inventoryById.set('croissant-1', inv('croissant-1', { pack_size: 1, square_variation_id: 'VAR_CROISSANT' }))
    expect(stockRowFor(d, 'croissant-4pk')).toBe('croissant-1')
    expect(stockRowFor(d, 'milk')).toBe('milk')
  })
})
