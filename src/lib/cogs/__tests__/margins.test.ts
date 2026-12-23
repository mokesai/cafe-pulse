import { describe, expect, it } from 'vitest'

import {
  computeMargin,
  recipeCostPerUnit,
  sortMarginRows,
  stockedCost,
  type MarginRow,
  type RecipeCost,
} from '../margins'
import { catalogVariationPrice, planPriceChanges } from '../sellable-prices'
import type { InventoryInfo, RecipeData } from '../recipe-resolver'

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
      ['p-latte', [{ id: 'r1', effective_from: '2026-01-01T00:00:00Z', effective_to: null, yield_qty: 1, yield_unit: 'each' }]],
    ]),
    linesByRecipeId: new Map([
      ['r1', [
        { inventory_item_id: 'milk', qty: 10, unit: 'oz', loss_pct: 10 },
        { inventory_item_id: 'cup', qty: 1, unit: 'each', loss_pct: 0 },
      ]],
    ]),
    overridesBySellable: new Map(),
    opsByOverrideId: new Map(),
    modifierOptionBySquareId: new Map(),
    modRecipesByOption: new Map(),
    modLinesByRecipe: new Map(),
    inventoryById: new Map([
      ['milk', inv('milk', { unit_type: 'oz', unit_cost: 0.05 })],
      ['cup', inv('cup', { unit_cost: 0.1 })],
    ]),
    ...over,
  }
}

const at = new Date('2026-12-01T12:00:00Z')
const recipe = (cost: number, incomplete = false): RecipeCost => ({ basis: 'recipe', cost, incomplete })

describe('recipeCostPerUnit (MOK-184)', () => {
  it('costs one unit of the base recipe, with loss', () => {
    // 10 oz × 1.1 × $0.05 + 1 cup × $0.10 = $0.65
    const c = recipeCostPerUnit(data(), 'VAR_LATTE', at)
    expect(c.basis).toBe('recipe')
    expect(c.cost).toBeCloseTo(0.65, 6)
    expect(c.incomplete).toBe(false)
  })

  it('marks the cost incomplete when an ingredient has no cost', () => {
    const d = data({ inventoryById: new Map([['milk', inv('milk', { unit_type: 'oz', unit_cost: 0 })], ['cup', inv('cup', { unit_cost: 0.1 })]]) })
    expect(recipeCostPerUnit(d, 'VAR_LATTE', at).incomplete).toBe(true)
  })

  it('marks the cost incomplete when an ingredient is missing from inventory', () => {
    const d = data({ inventoryById: new Map([['cup', inv('cup', { unit_cost: 0.1 })]]) })
    const c = recipeCostPerUnit(d, 'VAR_LATTE', at)
    expect(c.incomplete).toBe(true)
    expect(c.cost).toBeCloseTo(0.1, 6)
  })

  it('has no basis for a sellable without a recipe', () => {
    expect(recipeCostPerUnit(data({ recipesByProduct: new Map() }), 'VAR_LATTE', at).basis).toBe('none')
  })
})

describe('stockedCost', () => {
  const rows = [
    inv('pack', { square_variation_id: 'VAR_CROISSANT', pack_size: 4, unit_cost: 6 }),
    inv('stub', { square_variation_id: 'VAR_CROISSANT', pack_size: 1, unit_cost: 0 }),
    inv('single', { square_variation_id: 'VAR_CROISSANT', pack_size: 1, unit_cost: 1.55 }),
    inv('by-item', { square_item_id: 'ITEM_BAGEL', pack_size: 1, unit_cost: 1.25 }),
  ]

  it('uses the single row of a pack pair, skipping stubs with no cost', () => {
    expect(stockedCost(rows, 'VAR_CROISSANT', null)).toEqual({ basis: 'stocked', cost: 1.55, incomplete: false })
  })

  it('falls back to the item id when no row has the variation', () => {
    expect(stockedCost(rows, 'VAR_BAGEL', 'ITEM_BAGEL')?.cost).toBe(1.25)
  })

  it('returns null when nothing matches', () => {
    expect(stockedCost(rows, 'VAR_NONE', 'ITEM_NONE')).toBeNull()
  })
})

describe('computeMargin', () => {
  it('computes margin, margin % and COGS % at a fixed price', () => {
    const m = computeMargin({ priceCents: 500, recipe: recipe(1.25), targetPct: 30, unitsSold: 10 })
    expect(m).toMatchObject({ price: 5, recipe_cost: 1.25, margin: 3.75, margin_pct: 75, cogs_pct: 25, status: 'ok', shortfall: 0 })
  })

  it('flags an item whose COGS% is above target and sizes the shortfall', () => {
    // $2.00 cost on a $5.00 price is 40%; target 30% is $1.50; 10 sold → $5.00 over target.
    const m = computeMargin({ priceCents: 500, recipe: recipe(2), targetPct: 30, unitsSold: 10 })
    expect(m.status).toBe('above_target')
    expect(m.cogs_pct).toBe(40)
    expect(m.shortfall).toBe(5)
  })

  it('does not flag an item exactly at target', () => {
    expect(computeMargin({ priceCents: 500, recipe: recipe(1.5), targetPct: 30, unitsSold: 1 }).status).toBe('ok')
  })

  it('reports no_recipe before no_price', () => {
    expect(computeMargin({ priceCents: null, recipe: { basis: 'none', cost: 0, incomplete: false }, targetPct: 30, unitsSold: 0 }).status).toBe('no_recipe')
  })

  it('reports no_price for a missing or zero price', () => {
    expect(computeMargin({ priceCents: null, recipe: recipe(1), targetPct: 30, unitsSold: 0 }).status).toBe('no_price')
    expect(computeMargin({ priceCents: 0, recipe: recipe(1), targetPct: 30, unitsSold: 0 }).status).toBe('no_price')
  })

  it('shows figures but never flags an incomplete cost', () => {
    const m = computeMargin({ priceCents: 500, recipe: recipe(3, true), targetPct: 30, unitsSold: 10 })
    expect(m.status).toBe('incomplete_cost')
    expect(m.cogs_pct).toBe(60)
    expect(m.shortfall).toBe(0)
  })

  it('works for stocked items', () => {
    const m = computeMargin({ priceCents: 350, recipe: { basis: 'stocked', cost: 1.55, incomplete: false }, targetPct: 30, unitsSold: 4 })
    expect(m.status).toBe('above_target')
    expect(m.recipe_cost).toBe(1.55)
  })
})

describe('sortMarginRows', () => {
  const row = (name: string, status: MarginRow['status'], shortfall = 0, cogs_pct: number | null = null): MarginRow => ({
    sellable_id: name, product_id: name, name, price: null, recipe_cost: null, margin: null, margin_pct: null,
    cogs_pct, status, cost_basis: 'recipe', units_sold: 0, shortfall,
  })

  it('puts flagged items first, by dollars over target', () => {
    const sorted = sortMarginRows([
      row('ok', 'ok', 0, 20),
      row('small', 'above_target', 2, 45),
      row('none', 'no_recipe'),
      row('big', 'above_target', 9, 35),
      row('partial', 'incomplete_cost', 0, 50),
    ])
    expect(sorted.map(r => r.name)).toEqual(['big', 'small', 'partial', 'none', 'ok'])
  })
})

describe('catalogVariationPrice', () => {
  it('reads a fixed price in cents', () => {
    expect(catalogVariationPrice({ pricing_type: 'FIXED_PRICING', price_money: { amount: 475, currency: 'USD' } })).toEqual({ price_cents: 475, currency: 'USD' })
  })

  it('accepts amounts sent as strings or bigint', () => {
    expect(catalogVariationPrice({ price_money: { amount: '525' } }).price_cents).toBe(525)
    expect(catalogVariationPrice({ price_money: { amount: BigInt(600) } }).price_cents).toBe(600)
  })

  it('has no price for variable pricing or a missing amount', () => {
    expect(catalogVariationPrice({ pricing_type: 'VARIABLE_PRICING', price_money: { amount: 500 } }).price_cents).toBeNull()
    expect(catalogVariationPrice({}).price_cents).toBeNull()
  })
})

describe('planPriceChanges', () => {
  const open = [
    { id: 'p1', sellable_id: 's1', price_cents: 450, currency: 'USD' },
    { id: 'p2', sellable_id: 's2', price_cents: 500, currency: 'USD' },
    { id: 'p3', sellable_id: 's3', price_cents: 300, currency: 'USD' },
  ]

  it('keeps unchanged prices, closes and reopens changed ones, and adds new ones', () => {
    const plan = planPriceChanges(open, [
      { sellable_id: 's1', price_cents: 450, currency: 'USD' },
      { sellable_id: 's2', price_cents: 525, currency: 'USD' },
      { sellable_id: 's4', price_cents: 275, currency: 'USD' },
    ])
    expect(plan.unchanged).toBe(1)
    expect(plan.closeIds).toEqual(['p2'])
    expect(plan.insert).toEqual([
      { sellable_id: 's2', price_cents: 525, currency: 'USD' },
      { sellable_id: 's4', price_cents: 275, currency: 'USD' },
    ])
  })

  it('closes the open price when Square no longer has a fixed price', () => {
    const plan = planPriceChanges(open, [{ sellable_id: 's3', price_cents: null, currency: 'USD' }])
    expect(plan.closeIds).toEqual(['p3'])
    expect(plan.insert).toEqual([])
    expect(plan.withoutPrice).toBe(1)
  })

  it('leaves sellables that were not in this sync alone', () => {
    expect(planPriceChanges(open, []).closeIds).toEqual([])
  })

  it('counts a sellable once even if it appears twice', () => {
    const plan = planPriceChanges([], [
      { sellable_id: 's9', price_cents: 100, currency: 'USD' },
      { sellable_id: 's9', price_cents: 200, currency: 'USD' },
    ])
    expect(plan.insert).toHaveLength(1)
  })
})
