import { describe, expect, it } from 'vitest'

import { buildDepletionMovements, stockRowFor } from '../depletion'
import {
  convertQty,
  resolveEffective,
  resolveSaleLine,
  toStockQty,
  type InventoryInfo,
  type RecipeData,
} from '../recipe-resolver'

function inv(id: string, over: Partial<InventoryInfo> = {}): InventoryInfo {
  return {
    id, unit_cost: 1, unit_type: 'each', pack_size: 1, square_item_id: null, square_variation_id: null,
    content_qty: null, content_unit: null, ...over,
  }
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

  it('treats oz as fluid ounces against volume units (128 to the gallon)', () => {
    expect(convertQty(128, 'oz', 'gallon')).toBeCloseTo(1, 10)
    expect(convertQty(1, 'gallon', 'oz')).toBeCloseTo(128, 10)
    expect(convertQty(1, 'oz', 'ml')).toBeCloseTo(29.5735, 4)
    expect(convertQty(2, 'lb', 'oz')).toBe(32) // still a weight ounce against lb
  })

  it('10 grande lattes at 8.5 oz take 5 gallons of milk down to 4.336', () => {
    const d = data({
      linesByRecipeId: new Map([['r-new', [{ inventory_item_id: 'milk', qty: 8.5, unit: 'oz', loss_pct: 0 }]]]),
    })
    d.inventoryById.set('milk', inv('milk', { unit_type: 'gallon', unit_cost: 4 }))
    const r = resolveSaleLine(d, { sellableKey: 'VAR_LATTE', soldQty: 10, modifiers: [], at })
    expect(r.unitConversionIssues).toBe(0)
    const moves = buildDepletionMovements(d, r.ingredients, { salesTransactionItemId: 'l', orderId: 'o', lineName: 'Latte' })
    expect(moves).toHaveLength(1)
    expect(moves[0].quantity).toBeCloseTo(0.6641, 4) // 85 / 128
    expect(5 - moves[0].quantity).toBeCloseTo(4.336, 3)
  })

  it('dates the depletion at the sale time when given (MOK-262)', () => {
    const d = data()
    d.inventoryById.set('milk', inv('milk', { unit_type: 'gallon', unit_cost: 4 }))
    const r = resolveSaleLine(d, { sellableKey: 'VAR_LATTE', soldQty: 1, modifiers: [], at })
    const ctx = { salesTransactionItemId: 'l', orderId: 'o', lineName: 'Latte' }
    expect(buildDepletionMovements(d, r.ingredients, ctx)[0]).not.toHaveProperty('created_at')
    const [dated] = buildDepletionMovements(d, r.ingredients, { ...ctx, occurredAt: '2026-11-03T09:15:00Z' })
    expect(dated.created_at).toBe('2026-11-03T09:15:00Z')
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

describe('container sizes (MOK-179)', () => {
  const vanillaData = () => {
    const d = data({
      linesByRecipeId: new Map([['r-new', [{ inventory_item_id: 'vanilla', qty: 0.75, unit: 'oz', loss_pct: 0 }]]]), // 3 pumps x 1/4 oz
    })
    d.inventoryById.set('vanilla', inv('vanilla', { unit_type: 'each', unit_cost: 6.45, content_qty: 750, content_unit: 'ml' }))
    return d
  }

  it('3 pumps of vanilla (0.75 oz) take two 750 ml bottles down to 1.970', () => {
    const d = vanillaData()
    const r = resolveSaleLine(d, { sellableKey: 'VAR_LATTE', soldQty: 1, modifiers: [], at })
    expect(r.unitConversionIssues).toBe(0)
    const [move] = buildDepletionMovements(d, r.ingredients, { salesTransactionItemId: 'l', orderId: 'o', lineName: 'Vanilla latte' })
    expect(move.quantity).toBeCloseTo(0.0296, 4) // 22.18 ml / 750 ml
    expect(2 - move.quantity).toBeCloseTo(1.970, 3)
    expect(move.quantity * 6.45).toBeCloseTo(0.19, 2) // about 19 cents of syrup
  })

  it('still refuses oz from a bottle with no size set', () => {
    const d = vanillaData()
    d.inventoryById.set('vanilla', inv('vanilla', { unit_type: 'each' }))
    const r = resolveSaleLine(d, { sellableKey: 'VAR_LATTE', soldQty: 1, modifiers: [], at })
    expect(r.unitConversionIssues).toBe(1)
    expect(r.ingredients).toEqual([])
  })

  it('a recipe in "each" still takes whole units from a sized item', () => {
    expect(toStockQty(1, 'each', inv('x', { content_qty: 32, content_unit: 'oz' }))).toBe(1)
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

  it('takes a fraction of a case from a pack row with no single row', () => {
    const d = data()
    d.inventoryById.set('clam-case', inv('clam-case', { pack_size: 100, unit_cost: 0.25, square_item_id: 'manual-clam' }))
    const [m] = buildDepletionMovements(
      d,
      [{ inventory_item_id: 'clam-case', quantity: 1, unit_cost: 0.25, source: 'recipe' }],
      { salesTransactionItemId: 'l', orderId: 'o', lineName: 'Panini' },
    )
    expect(m.inventory_item_id).toBe('clam-case')
    expect(m.quantity).toBe(0.01)
    expect(m.unit_cost).toBe(25)
  })
})

describe('grams (MOK-180)', () => {
  it('converts grams against lb and weight oz, and refuses grams against volume', () => {
    expect(convertQty(18, 'g', 'lb')).toBeCloseTo(0.039683, 6)
    expect(convertQty(1, 'lb', 'g')).toBeCloseTo(453.59237, 5)
    expect(convertQty(28.349523125, 'g', 'oz')).toBeCloseTo(1, 10)
    expect(convertQty(10, 'g', 'ml')).toBeNull()
  })
})
