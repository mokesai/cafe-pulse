/**
 * MOK-184: margin per sellable = Square menu price − base recipe cost.
 *
 * An item is flagged when its COGS% (recipe cost ÷ price) is above the
 * tenant's target_cogs_percentage_pct. v1 uses the base recipe only:
 * modifier costs (oat milk, extra shot) are not included.
 *
 * Items with no recipe that are sold straight from stock (bakery, bottles)
 * use the unit cost of their single (pack_size 1) inventory row: the
 * customer-facing half of a pack pair.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadRecipeData, resolveSaleLine, type InventoryInfo, type RecipeData } from './recipe-resolver'

export type MarginStatus = 'ok' | 'above_target' | 'no_price' | 'no_recipe' | 'incomplete_cost'

export interface RecipeCost {
  /** Where the cost comes from: a recipe, a stocked inventory row, or nothing. */
  basis: 'recipe' | 'stocked' | 'none'
  /** Cost of one unit, in dollars. */
  cost: number
  /** True when a line had no cost, no inventory match, or no unit conversion. */
  incomplete: boolean
}

export interface MarginRow {
  sellable_id: string
  product_id: string
  name: string
  price: number | null
  recipe_cost: number | null
  margin: number | null
  margin_pct: number | null
  cogs_pct: number | null
  status: MarginStatus
  cost_basis: RecipeCost['basis']
  units_sold: number
  /** Dollars per period that would be saved if the item were at target COGS%. */
  shortfall: number
}

const round = (n: number, places = 2) => Number(n.toFixed(places))

/** Cost of one unit of a sellable from its base recipe, at the given time. */
export function recipeCostPerUnit(data: RecipeData, variationKey: string, at: Date): RecipeCost {
  const line = resolveSaleLine(data, { sellableKey: variationKey, soldQty: 1, modifiers: [], at })
  const zeroCost = line.ingredients.some(i => !(i.unit_cost > 0))
  const cost = line.ingredients.reduce((sum, i) => sum + i.quantity * i.unit_cost, 0)
  return {
    basis: line.hasRecipe ? 'recipe' : 'none',
    cost,
    incomplete: line.missingCostLines > 0 || line.unitConversionIssues > 0 || zeroCost || (line.hasRecipe && line.ingredients.length === 0),
  }
}

/**
 * Cost of a sellable sold straight from stock: the single (pack_size 1) inventory
 * row for the variation, else for the item. Rows with no cost are stubs and skipped.
 */
export function stockedCost(
  inventory: Iterable<InventoryInfo>,
  variationId: string,
  squareItemId: string | null,
): RecipeCost | null {
  let byItem: InventoryInfo | null = null
  for (const inv of inventory) {
    if (inv.pack_size !== 1 || !(inv.unit_cost > 0)) continue
    if (inv.square_variation_id === variationId) return { basis: 'stocked', cost: inv.unit_cost, incomplete: false }
    if (!byItem && squareItemId && inv.square_item_id === squareItemId && !inv.square_variation_id) byItem = inv
  }
  return byItem ? { basis: 'stocked', cost: byItem.unit_cost, incomplete: false } : null
}

/** Margin figures and status for one sellable. Pure. */
export function computeMargin(input: {
  priceCents: number | null
  recipe: RecipeCost
  targetPct: number
  unitsSold: number
}): Pick<MarginRow, 'price' | 'recipe_cost' | 'margin' | 'margin_pct' | 'cogs_pct' | 'status' | 'shortfall'> {
  const price = input.priceCents === null ? null : input.priceCents / 100
  const hasCost = input.recipe.basis !== 'none'
  const cost = hasCost ? round(input.recipe.cost, 4) : null
  const empty = { margin: null, margin_pct: null, cogs_pct: null, shortfall: 0 }

  if (!hasCost) return { price, recipe_cost: null, ...empty, status: 'no_recipe' }
  if (price === null || price <= 0) return { price, recipe_cost: cost, ...empty, status: 'no_price' }

  const c = input.recipe.cost
  const cogsPct = (c / price) * 100
  const result = {
    price,
    recipe_cost: cost,
    margin: round(price - c),
    margin_pct: round(((price - c) / price) * 100, 1),
    cogs_pct: round(cogsPct, 1),
  }
  if (input.recipe.incomplete) return { ...result, shortfall: 0, status: 'incomplete_cost' }

  const targetCost = price * (input.targetPct / 100)
  const above = cogsPct > input.targetPct
  return {
    ...result,
    status: above ? 'above_target' : 'ok',
    shortfall: above ? round((c - targetCost) * input.unitsSold) : 0,
  }
}

const STATUS_ORDER: Record<MarginStatus, number> = {
  above_target: 0,
  incomplete_cost: 1,
  no_price: 2,
  no_recipe: 3,
  ok: 4,
}

/** Worst first: flagged items by dollars lost, then by COGS%, then the rest by status and sales. */
export function sortMarginRows(rows: MarginRow[]): MarginRow[] {
  return [...rows].sort((a, b) =>
    STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
    || b.shortfall - a.shortfall
    || (b.cogs_pct ?? -1) - (a.cogs_pct ?? -1)
    || b.units_sold - a.units_sold
    || a.name.localeCompare(b.name))
}

export const MARGIN_SALES_WINDOW_DAYS = 30
const PAGE = 1000

export interface MarginReport {
  targetPct: number
  windowDays: number
  rows: MarginRow[]
  summary: Record<MarginStatus, number> & { total: number }
}

/** Load and compute margins for every active sellable of the tenant. All queries are tenant-scoped. */
export async function loadMargins(
  supabase: SupabaseClient,
  tenantId: string,
  opts: { now?: Date } = {},
): Promise<MarginReport> {
  const now = opts.now ?? new Date()

  const { data: tenant, error: tenantError } = await supabase
    .from('tenants')
    .select('target_cogs_percentage_pct')
    .eq('id', tenantId)
    .single()
  if (tenantError) throw new Error(tenantError.message)
  const targetPct = Number(tenant?.target_cogs_percentage_pct ?? 30)

  const recipeData = await loadRecipeData(supabase, tenantId)

  const { data: sellables, error: sellablesError } = await supabase
    .from('cogs_sellables')
    .select('id, product_id, name, square_variation_id, cogs_products(square_item_id)')
    .eq('tenant_id', tenantId)
    .eq('is_active', true)
  if (sellablesError) throw new Error(sellablesError.message)

  // Current price per sellable.
  const priceBySellable = new Map<string, number>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('cogs_sellable_prices')
      .select('sellable_id, price_cents')
      .eq('tenant_id', tenantId)
      .is('effective_to', null)
      .order('id')
      .range(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    for (const p of data ?? []) priceBySellable.set(p.sellable_id, Number(p.price_cents))
    if (!data || data.length < PAGE) break
  }

  // Units sold per variation, by sale time.
  const since = new Date(now.getTime() - MARGIN_SALES_WINDOW_DAYS * 86_400_000).toISOString()
  const soldByVariation = new Map<string, number>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('sales_transaction_items')
      .select('square_catalog_object_id, quantity, variation:metadata->>variation_id, sales_transactions!inner(ordered_at)')
      .eq('tenant_id', tenantId)
      .gte('sales_transactions.ordered_at', since)
      .order('id')
      .range(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    for (const row of data ?? []) {
      const key = (row.variation as string | null) || row.square_catalog_object_id
      soldByVariation.set(key, (soldByVariation.get(key) ?? 0) + Number(row.quantity ?? 0))
    }
    if (!data || data.length < PAGE) break
  }

  const rows: MarginRow[] = (sellables ?? []).map(s => {
    const unitsSold = soldByVariation.get(s.square_variation_id) ?? 0
    const product = (Array.isArray(s.cogs_products) ? s.cogs_products[0] : s.cogs_products) as { square_item_id?: string } | null
    let cost = recipeCostPerUnit(recipeData, s.square_variation_id, now)
    if (cost.basis === 'none') {
      cost = stockedCost(recipeData.inventoryById.values(), s.square_variation_id, product?.square_item_id ?? null) ?? cost
    }
    const figures = computeMargin({ priceCents: priceBySellable.get(s.id) ?? null, recipe: cost, targetPct, unitsSold })
    return {
      sellable_id: s.id,
      product_id: s.product_id,
      name: s.name,
      cost_basis: cost.basis,
      units_sold: unitsSold,
      ...figures,
    }
  })

  const summary = { total: rows.length, ok: 0, above_target: 0, no_price: 0, no_recipe: 0, incomplete_cost: 0 }
  for (const r of rows) summary[r.status] += 1

  return { targetPct, windowDays: MARGIN_SALES_WINDOW_DAYS, rows: sortMarginRows(rows), summary }
}
