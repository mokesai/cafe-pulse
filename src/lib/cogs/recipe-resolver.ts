/**
 * Recipe resolution for a sold Square line (MOK-179).
 *
 * Shared by the COGS report (theoretical cost) and sales sync (ingredient depletion), so both
 * read recipes the same way: the recipe in effect at the sale time, the sellable's override ops,
 * modifier-option recipes, yield, loss % and unit conversion.
 *
 * Every row in cogs_product_recipes / cogs_modifier_option_recipes is approved: AI estimates live
 * in ai_recipe_estimates until an operator approves them, which promotes them into those tables.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

export type Unit = 'each' | 'g' | 'lb' | 'oz' | 'gallon' | 'liter' | 'ml'

/** Units a recipe line may use (MOK-180). Stock units are the same minus 'g'. */
export const RECIPE_UNITS: readonly Unit[] = ['each', 'g', 'oz', 'lb', 'ml', 'liter', 'gallon']

export function toUnit(value: unknown): Unit | null {
  if (typeof value !== 'string') return null
  const v = value.trim().toLowerCase()
  return (RECIPE_UNITS as readonly string[]).includes(v) ? (v as Unit) : null
}

const GRAMS_PER: Partial<Record<Unit, number>> = {
  g: 1,
  oz: 28.349523125, // weight ounce
  lb: 453.59237,
}

const ML_PER: Partial<Record<Unit, number>> = {
  ml: 1,
  liter: 1000,
  gallon: 3785.411784,
  oz: 29.5735295625, // US fluid ounce; 128 to the gallon
}

/**
 * Convert between recipe and stock units. Weight units (g, oz, lb) convert among themselves,
 * with oz a weight ounce; volume units (ml, liter, gallon, oz) convert among themselves, with oz
 * a US fluid ounce. A latte recipe's "8 oz milk" comes off milk stocked in gallons, and "18 g"
 * of espresso comes off beans stocked in lb. Returns null across kinds (each vs oz, g vs ml).
 */
export function convertQty(qty: number, from: Unit, to: Unit): number | null {
  if (!Number.isFinite(qty)) return null
  if (from === to) return qty

  const fromG = GRAMS_PER[from]
  const toG = GRAMS_PER[to]
  if (fromG && toG) return (qty * fromG) / toG

  const fromMl = ML_PER[from]
  const toMl = ML_PER[to]
  if (fromMl && toMl) return (qty * fromMl) / toMl

  return null
}

export type RecipeLine = {
  inventory_item_id: string
  qty: number
  unit: string
  loss_pct: number
}

export type OverrideOpType = 'add' | 'remove' | 'replace' | 'multiplier'

export type OverrideOp = {
  op_type: OverrideOpType
  target_inventory_item_id: string | null
  new_inventory_item_id: string | null
  qty: number | null
  unit: string | null
  multiplier: number | null
  loss_pct: number | null
  created_at: string
}

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v)

export function applyOverrideOps(baseLines: RecipeLine[], ops: OverrideOp[]): RecipeLine[] {
  const byItem = new Map<string, RecipeLine>()
  for (const line of baseLines) {
    byItem.set(line.inventory_item_id, { ...line })
  }

  const sortedOps = [...ops].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())

  for (const op of sortedOps) {
    if (op.op_type === 'remove') {
      if (op.target_inventory_item_id) byItem.delete(op.target_inventory_item_id)
      continue
    }

    if (op.op_type === 'multiplier') {
      const multiplier = finite(op.multiplier) ? op.multiplier : null
      if (!multiplier) continue
      if (op.target_inventory_item_id) {
        const existing = byItem.get(op.target_inventory_item_id)
        if (existing) existing.qty *= multiplier
      } else {
        for (const line of byItem.values()) line.qty *= multiplier
      }
      continue
    }

    if (op.op_type === 'replace') {
      if (!op.target_inventory_item_id || !op.new_inventory_item_id) continue
      const base = byItem.get(op.target_inventory_item_id) ?? null
      byItem.delete(op.target_inventory_item_id)
      byItem.set(op.new_inventory_item_id, {
        inventory_item_id: op.new_inventory_item_id,
        qty: finite(op.qty) ? op.qty : base?.qty ?? 0,
        unit: typeof op.unit === 'string' ? op.unit : base?.unit ?? 'each',
        loss_pct: finite(op.loss_pct) ? op.loss_pct : base?.loss_pct ?? 0,
      })
      continue
    }

    if (op.op_type === 'add') {
      const newId = op.new_inventory_item_id || op.target_inventory_item_id
      if (!newId) continue
      const qty = finite(op.qty) ? op.qty : null
      const unit = typeof op.unit === 'string' ? op.unit : null
      if (!qty || !unit) continue
      byItem.set(newId, {
        inventory_item_id: newId,
        qty,
        unit,
        loss_pct: finite(op.loss_pct) ? op.loss_pct : 0,
      })
    }
  }

  return [...byItem.values()]
}

/** The Square id a sale line should be matched on: the variation when known. */
export function extractSellableKey(row: { square_catalog_object_id: string; metadata: unknown }): string {
  if (row.metadata && typeof row.metadata === 'object') {
    const meta = row.metadata as Record<string, unknown>
    if (typeof meta.variation_id === 'string' && meta.variation_id) return meta.variation_id
    if (typeof meta.original_catalog_object_id === 'string' && meta.original_catalog_object_id) {
      return meta.original_catalog_object_id
    }
  }
  return row.square_catalog_object_id
}

export type SaleModifier = { square_modifier_id: string; name: string | null; quantity: number }

export function extractModifiers(metadata: unknown): SaleModifier[] {
  if (!metadata || typeof metadata !== 'object') return []
  const mods = (metadata as Record<string, unknown>).modifiers
  if (!Array.isArray(mods)) return []
  return mods.flatMap(mod => {
    if (!mod || typeof mod !== 'object') return []
    const m = mod as Record<string, unknown>
    const id = typeof m.catalog_object_id === 'string' ? m.catalog_object_id : null
    if (!id) return []
    const name = typeof m.name === 'string' ? m.name : null
    const quantity = typeof m.quantity === 'string' ? Number(m.quantity) : typeof m.quantity === 'number' ? m.quantity : 1
    const qty = Number.isFinite(quantity) && quantity > 0 ? quantity : 1
    return [{ square_modifier_id: id, name, quantity: qty }]
  })
}

type Effective = { id: string; effective_from: string; effective_to: string | null }

/** The row in effect at `at`: started on or before it, not yet ended, latest start wins. */
export function resolveEffective<T extends Effective>(list: T[] | undefined, at: Date): T | null {
  if (!list || list.length === 0) return null
  const atMs = at.getTime()
  let best: T | null = null
  for (const r of list) {
    const from = new Date(r.effective_from).getTime()
    const to = r.effective_to ? new Date(r.effective_to).getTime() : null
    if (Number.isNaN(from)) continue
    if (from > atMs) continue
    if (to !== null && atMs >= to) continue
    if (!best || from > new Date(best.effective_from).getTime()) best = r
  }
  return best
}

export type InventoryInfo = {
  id: string
  unit_cost: number
  unit_type: Unit | null
  pack_size: number
  square_item_id: string | null
  square_variation_id: string | null
  /** What one stock unit holds (750 ml per bottle). Null when not set. */
  content_qty: number | null
  content_unit: Unit | null
}

/**
 * Convert a recipe amount into the item's stock unit. Direct conversion first (oz to gallon);
 * when stock is counted per container ("each") and the item has a content size, convert to the
 * content unit and divide by the size: 0.75 oz from 750 ml bottles is 0.0296 of a bottle.
 */
export function toStockQty(qty: number, recipeUnit: Unit, inv: InventoryInfo): number | null {
  if (!inv.unit_type) return null
  const direct = convertQty(qty, recipeUnit, inv.unit_type)
  if (direct !== null) return direct
  if (inv.content_qty && inv.content_qty > 0 && inv.content_unit) {
    const inContentUnit = convertQty(qty, recipeUnit, inv.content_unit)
    if (inContentUnit === null) return null
    const containers = inContentUnit / inv.content_qty
    // Stock counted in containers ("each"); otherwise the container is itself in a convertible unit.
    return inv.unit_type === 'each' ? containers : null
  }
  return null
}

export type RecipeData = {
  sellableByVariation: Map<string, { id: string; product_id: string; name: string }>
  sellableById: Map<string, { id: string; product_id: string; name: string }>
  aliasToSellableId: Map<string, string>
  recipesByProduct: Map<string, Array<Effective & { yield_qty: number; yield_unit: string }>>
  linesByRecipeId: Map<string, RecipeLine[]>
  overridesBySellable: Map<string, Effective[]>
  opsByOverrideId: Map<string, OverrideOp[]>
  modifierOptionBySquareId: Map<string, { id: string; name: string }>
  modRecipesByOption: Map<string, Effective[]>
  modLinesByRecipe: Map<string, RecipeLine[]>
  inventoryById: Map<string, InventoryInfo>
}

const NO_ID = '00000000-0000-0000-0000-000000000000'
const nonEmpty = (ids: string[]) => (ids.length ? ids : [NO_ID])

async function selectIn<T>(
  build: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  ids: string[],
  chunkSize = 200,
): Promise<T[]> {
  const out: T[] = []
  const list = nonEmpty(ids)
  for (let i = 0; i < list.length; i += chunkSize) {
    const { data, error } = await build(list.slice(i, i + chunkSize))
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
  }
  return out
}

function toRecipeLine(l: { inventory_item_id: string; qty: unknown; unit: unknown; loss_pct: unknown }): RecipeLine {
  return {
    inventory_item_id: l.inventory_item_id,
    qty: Number(l.qty ?? 0),
    unit: String(l.unit ?? 'each'),
    loss_pct: Number(l.loss_pct ?? 0),
  }
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key) ?? []
  list.push(value)
  map.set(key, list)
}

/** Load everything needed to resolve a tenant's recipes. Every query is scoped to the tenant. */
export async function loadRecipeData(supabase: SupabaseClient, tenantId: string): Promise<RecipeData> {
  const { data: sellables, error: sellablesError } = await supabase
    .from('cogs_sellables')
    .select('id, square_variation_id, product_id, name')
    .eq('tenant_id', tenantId)
    .eq('is_active', true)
  if (sellablesError) throw new Error(sellablesError.message)

  const { data: aliases, error: aliasesError } = await supabase
    .from('cogs_sellable_aliases')
    .select('square_variation_id, sellable_id')
    .eq('tenant_id', tenantId)
  if (aliasesError) throw new Error(aliasesError.message)

  const sellableByVariation = new Map<string, { id: string; product_id: string; name: string }>()
  const sellableById = new Map<string, { id: string; product_id: string; name: string }>()
  for (const s of sellables ?? []) {
    const value = { id: s.id, product_id: s.product_id, name: s.name }
    sellableByVariation.set(s.square_variation_id, value)
    sellableById.set(s.id, value)
  }
  const aliasToSellableId = new Map<string, string>()
  for (const a of aliases ?? []) {
    if (a.square_variation_id && a.sellable_id) aliasToSellableId.set(a.square_variation_id, a.sellable_id)
  }

  const productIds = [...new Set((sellables ?? []).map(s => s.product_id))]
  const sellableIds = [...sellableById.keys()]

  const productRecipes = await selectIn<{ id: string; product_id: string; effective_from: string; effective_to: string | null; yield_qty: number; yield_unit: string }>(
    chunk => supabase
      .from('cogs_product_recipes')
      .select('id, product_id, effective_from, effective_to, yield_qty, yield_unit')
      .eq('tenant_id', tenantId)
      .in('product_id', chunk),
    productIds,
  )
  const recipesByProduct: RecipeData['recipesByProduct'] = new Map()
  for (const r of productRecipes) {
    push(recipesByProduct, r.product_id, {
      id: r.id,
      effective_from: r.effective_from,
      effective_to: r.effective_to ?? null,
      yield_qty: Number(r.yield_qty ?? 1),
      yield_unit: r.yield_unit ?? 'each',
    })
  }

  const recipeLines = await selectIn<{ recipe_id: string; inventory_item_id: string; qty: number; unit: string; loss_pct: number }>(
    chunk => supabase
      .from('cogs_product_recipe_lines')
      .select('recipe_id, inventory_item_id, qty, unit, loss_pct')
      .eq('tenant_id', tenantId)
      .in('recipe_id', chunk),
    productRecipes.map(r => r.id),
  )
  const linesByRecipeId: RecipeData['linesByRecipeId'] = new Map()
  for (const l of recipeLines) push(linesByRecipeId, l.recipe_id, toRecipeLine(l))

  const overrides = await selectIn<{ id: string; sellable_id: string; effective_from: string; effective_to: string | null }>(
    chunk => supabase
      .from('cogs_sellable_recipe_overrides')
      .select('id, sellable_id, effective_from, effective_to')
      .eq('tenant_id', tenantId)
      .in('sellable_id', chunk),
    sellableIds,
  )
  const overridesBySellable: RecipeData['overridesBySellable'] = new Map()
  for (const o of overrides) {
    push(overridesBySellable, o.sellable_id, { id: o.id, effective_from: o.effective_from, effective_to: o.effective_to ?? null })
  }

  const ops = await selectIn<{
    override_id: string
    op_type: string
    target_inventory_item_id: string | null
    new_inventory_item_id: string | null
    qty: number | null
    unit: string | null
    multiplier: number | null
    loss_pct: number | null
    created_at: string
  }>(
    chunk => supabase
      .from('cogs_sellable_recipe_override_ops')
      .select('override_id, op_type, target_inventory_item_id, new_inventory_item_id, qty, unit, multiplier, loss_pct, created_at')
      .eq('tenant_id', tenantId)
      .in('override_id', chunk),
    overrides.map(o => o.id),
  )
  const opsByOverrideId: RecipeData['opsByOverrideId'] = new Map()
  const num = (v: unknown) => (v !== null && v !== undefined ? Number(v) : null)
  for (const op of ops) {
    push(opsByOverrideId, op.override_id, {
      op_type: op.op_type as OverrideOpType,
      target_inventory_item_id: op.target_inventory_item_id ?? null,
      new_inventory_item_id: op.new_inventory_item_id ?? null,
      qty: num(op.qty),
      unit: op.unit ?? null,
      multiplier: num(op.multiplier),
      loss_pct: num(op.loss_pct),
      created_at: op.created_at,
    })
  }

  const { data: modifierOptions, error: modifierOptionsError } = await supabase
    .from('cogs_modifier_options')
    .select('id, square_modifier_id, name')
    .eq('tenant_id', tenantId)
  if (modifierOptionsError) throw new Error(modifierOptionsError.message)

  const modifierOptionBySquareId = new Map<string, { id: string; name: string }>()
  for (const mo of modifierOptions ?? []) {
    modifierOptionBySquareId.set(mo.square_modifier_id, { id: mo.id, name: mo.name })
  }

  const modRecipes = await selectIn<{ id: string; modifier_option_id: string; effective_from: string; effective_to: string | null }>(
    chunk => supabase
      .from('cogs_modifier_option_recipes')
      .select('id, modifier_option_id, effective_from, effective_to')
      .eq('tenant_id', tenantId)
      .in('modifier_option_id', chunk),
    (modifierOptions ?? []).map(m => m.id),
  )
  const modRecipesByOption: RecipeData['modRecipesByOption'] = new Map()
  for (const r of modRecipes) {
    push(modRecipesByOption, r.modifier_option_id, { id: r.id, effective_from: r.effective_from, effective_to: r.effective_to ?? null })
  }

  const modLines = await selectIn<{ recipe_id: string; inventory_item_id: string; qty: number; unit: string; loss_pct: number }>(
    chunk => supabase
      .from('cogs_modifier_option_recipe_lines')
      .select('recipe_id, inventory_item_id, qty, unit, loss_pct')
      .eq('tenant_id', tenantId)
      .in('recipe_id', chunk),
    modRecipes.map(r => r.id),
  )
  const modLinesByRecipe: RecipeData['modLinesByRecipe'] = new Map()
  for (const l of modLines) push(modLinesByRecipe, l.recipe_id, toRecipeLine(l))

  const { data: inventory, error: inventoryError } = await supabase
    .from('inventory_items')
    .select('id, unit_cost, unit_type, pack_size, square_item_id, square_variation_id, content_qty, content_unit')
    .eq('tenant_id', tenantId)
  if (inventoryError) throw new Error(inventoryError.message)

  const inventoryById = new Map<string, InventoryInfo>()
  for (const r of inventory ?? []) {
    inventoryById.set(r.id, {
      id: r.id,
      unit_cost: Number(r.unit_cost ?? 0),
      unit_type: toUnit(r.unit_type),
      pack_size: Number(r.pack_size) || 1,
      square_item_id: r.square_item_id ?? null,
      square_variation_id: r.square_variation_id ?? null,
      content_qty: r.content_qty !== null && r.content_qty !== undefined ? Number(r.content_qty) : null,
      content_unit: toUnit(r.content_unit),
    })
  }

  return {
    sellableByVariation,
    sellableById,
    aliasToSellableId,
    recipesByProduct,
    linesByRecipeId,
    overridesBySellable,
    opsByOverrideId,
    modifierOptionBySquareId,
    modRecipesByOption,
    modLinesByRecipe,
    inventoryById,
  }
}

export type ResolvedIngredient = {
  inventory_item_id: string
  /** Amount used, in the inventory row's own unit. */
  quantity: number
  unit_cost: number
  source: 'recipe' | 'modifier'
}

export type ResolvedSaleLine = {
  sellable: { id: string; product_id: string; name: string } | null
  hasRecipe: boolean
  modifiersSeen: number
  mappedModifiers: number
  modifiersWithRecipe: number
  missingCostLines: number
  unitConversionIssues: number
  ingredients: ResolvedIngredient[]
}

export function findSellable(data: RecipeData, sellableKey: string) {
  const direct = data.sellableByVariation.get(sellableKey)
  if (direct) return direct
  const aliasId = data.aliasToSellableId.get(sellableKey)
  return aliasId ? data.sellableById.get(aliasId) ?? null : null
}

/**
 * Work out which ingredients one sold line used. Quantities are in each inventory row's unit,
 * scaled by the sold quantity, yield and loss %. Lines that can't be costed or converted are
 * counted, not thrown.
 */
export function resolveSaleLine(
  data: RecipeData,
  input: { sellableKey: string; soldQty: number; modifiers: SaleModifier[]; at: Date },
): ResolvedSaleLine {
  const result: ResolvedSaleLine = {
    sellable: findSellable(data, input.sellableKey),
    hasRecipe: false,
    modifiersSeen: input.modifiers.length,
    mappedModifiers: 0,
    modifiersWithRecipe: 0,
    missingCostLines: 0,
    unitConversionIssues: 0,
    ingredients: [],
  }
  const { soldQty, at } = input
  if (!Number.isFinite(soldQty) || soldQty <= 0) return result

  const addLine = (line: RecipeLine, scale: number, source: ResolvedIngredient['source']) => {
    const inv = data.inventoryById.get(line.inventory_item_id)
    const recipeUnit = toUnit(line.unit)
    if (!inv || !inv.unit_type || !recipeUnit) {
      result.missingCostLines += 1
      return
    }
    const rawQty = Number(line.qty ?? 0)
    if (!Number.isFinite(rawQty) || rawQty <= 0) return
    const withLoss = rawQty * (1 + Number(line.loss_pct ?? 0) / 100)
    const qtyInInvUnit = toStockQty(withLoss * scale, recipeUnit, inv)
    if (qtyInInvUnit === null) {
      result.unitConversionIssues += 1
      return
    }
    result.ingredients.push({ inventory_item_id: inv.id, quantity: qtyInInvUnit, unit_cost: inv.unit_cost, source })
  }

  const sellable = result.sellable
  let lines: RecipeLine[] = []
  let yieldQty = 1
  if (sellable) {
    const recipe = resolveEffective(data.recipesByProduct.get(sellable.product_id), at)
    if (recipe) {
      result.hasRecipe = true
      yieldQty = Number(recipe.yield_qty ?? 1)
      if (toUnit(recipe.yield_unit) && toUnit(recipe.yield_unit) !== 'each') result.unitConversionIssues += 1
      lines = (data.linesByRecipeId.get(recipe.id) ?? []).filter(l => Number.isFinite(l.qty) && l.qty > 0)
    }
    const override = resolveEffective(data.overridesBySellable.get(sellable.id), at)
    if (override) lines = applyOverrideOps(lines, data.opsByOverrideId.get(override.id) ?? [])
  }

  const perUnitFactor = yieldQty > 0 ? 1 / yieldQty : 1
  for (const line of lines) addLine(line, perUnitFactor * soldQty, 'recipe')

  for (const mod of input.modifiers) {
    const option = data.modifierOptionBySquareId.get(mod.square_modifier_id)
    if (!option) continue
    result.mappedModifiers += 1
    const modRecipe = resolveEffective(data.modRecipesByOption.get(option.id), at)
    if (!modRecipe) continue
    result.modifiersWithRecipe += 1
    for (const line of data.modLinesByRecipe.get(modRecipe.id) ?? []) {
      addLine(line, soldQty * mod.quantity, 'modifier')
    }
  }

  return result
}
