/**
 * Recipe coverage for a tenant (MOK-180/181): every active product's recipe status, units sold
 * in the last 90 days, coverage %, pending estimates, and the ingredients a recipe may use.
 *
 * Status: recipe (approved recipe in effect now) · pending (AI estimate awaiting review) ·
 * stocked (sold as a stocked item, so the sale takes stock directly) · missing (needs a recipe).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { recipeIngredientRows } from '@/lib/cogs/ingredient-candidates'
import { coreCandidateCount, inventoryFingerprint, MIN_RECIPE_CANDIDATES } from '@/lib/cogs/draft-inputs'

export type RecipeStatus = 'recipe' | 'pending' | 'stocked' | 'missing'

const SALES_WINDOW_DAYS = 90
const PAGE = 1000

export async function loadRecipeCoverage(supabase: SupabaseClient, tenantId: string) {
  const now = new Date()
  const nowIso = now.toISOString()

  const [productsRes, sellablesRes, recipesRes, estimatesRes, inventoryRes] = await Promise.all([
    supabase.from('cogs_products').select('id, name, category, square_item_id').eq('tenant_id', tenantId).eq('is_active', true),
    supabase.from('cogs_sellables').select('id, product_id, square_variation_id, name').eq('tenant_id', tenantId).eq('is_active', true),
    supabase
      .from('cogs_product_recipes')
      .select('id, product_id, effective_from, effective_to')
      .eq('tenant_id', tenantId)
      .lte('effective_from', nowIso),
    supabase
      .from('ai_recipe_estimates')
      .select('id, product_id, product_name, estimated_ingredients, ai_model, ai_confidence, ai_reasoning, review_status, generated_at, inventory_fingerprint, variation_changes')
      .eq('tenant_id', tenantId)
      .in('review_status', ['pending', 'edited'])
      // Stable order: a regenerated draft stays where it was in the queue (MOK-262).
      .order('product_name', { ascending: true })
      .order('id', { ascending: true }),
    supabase
      .from('inventory_items')
      .select('id, item_name, unit_type, unit_cost, item_type, is_ingredient, pack_size, square_item_id, square_variation_id, content_qty, content_unit')
      .eq('tenant_id', tenantId)
      .is('deleted_at', null)
      .order('item_name'),
  ])
  for (const r of [productsRes, sellablesRes, recipesRes, estimatesRes, inventoryRes]) {
    if (r.error) throw new Error(r.error.message)
  }

  // MOK-261: which variations named in drafts already have a hand-entered override in effect.
  type Plan = { base_sellable_id?: string | null; variations?: Array<{ sellable_id: string; name: string; ops: unknown[] }>; notes?: string[] }
  const planOf = (e: { variation_changes?: unknown }) => (e.variation_changes ?? null) as Plan | null
  // Every variation of a product with a draft is listed, so a size the AI left out is visible.
  const draftProducts = new Set((estimatesRes.data ?? []).map(e => e.product_id as string | null).filter(Boolean))
  const sellablesByProduct = new Map<string, Array<{ id: string; name: string }>>()
  for (const s of [...(sellablesRes.data ?? [])].sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')))) {
    if (!draftProducts.has(s.product_id as string)) continue
    const list = sellablesByProduct.get(s.product_id as string) ?? []
    list.push({ id: s.id as string, name: (s.name as string | null) || 'Variation' })
    sellablesByProduct.set(s.product_id as string, list)
  }
  const draftSellableIds = [...sellablesByProduct.values()].flat().map(s => s.id)
  const manualOverride = new Set<string>()
  if (draftSellableIds.length) {
    const { data: overrides, error: overridesError } = await supabase
      .from('cogs_sellable_recipe_overrides')
      .select('sellable_id, notes, effective_to')
      .eq('tenant_id', tenantId)
      .in('sellable_id', draftSellableIds)
      .lte('effective_from', nowIso)
    if (overridesError) throw new Error(overridesError.message)
    for (const o of overrides ?? []) {
      if ((!o.effective_to || o.effective_to > nowIso) && !String(o.notes ?? '').startsWith('AI-estimated')) {
        manualOverride.add(o.sellable_id as string)
      }
    }
  }
  const sellableName = new Map((sellablesRes.data ?? []).map(s => [s.id as string, (s.name as string | null) ?? '']))

  // Units sold per Square variation over the window.
  const since = new Date(now.getTime() - SALES_WINDOW_DAYS * 86_400_000).toISOString()
  const soldByVariation = new Map<string, number>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('sales_transaction_items')
      .select('square_catalog_object_id, quantity, variation:metadata->>variation_id')
      .eq('tenant_id', tenantId)
      .gte('created_at', since)
      .order('id')
      .range(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    for (const row of data ?? []) {
      const key = (row.variation as string | null) || row.square_catalog_object_id
      soldByVariation.set(key, (soldByVariation.get(key) ?? 0) + Number(row.quantity ?? 0))
    }
    if (!data || data.length < PAGE) break
  }

  const inventory = inventoryRes.data ?? []
  const stockedIds = new Set<string>()
  for (const item of inventory) {
    if (item.item_type === 'prepared') continue
    if (item.square_variation_id) stockedIds.add(item.square_variation_id)
    else if (item.square_item_id) stockedIds.add(item.square_item_id)
  }

  const variationsByProduct = new Map<string, string[]>()
  for (const s of sellablesRes.data ?? []) {
    const list = variationsByProduct.get(s.product_id) ?? []
    list.push(s.square_variation_id)
    variationsByProduct.set(s.product_id, list)
  }

  const currentRecipe = new Map<string, string>()
  for (const r of recipesRes.data ?? []) {
    if (r.effective_to && new Date(r.effective_to) <= now) continue
    currentRecipe.set(r.product_id, r.id)
  }
  const pendingByProduct = new Map<string, string>()
  for (const e of estimatesRes.data ?? []) {
    if (e.product_id) pendingByProduct.set(e.product_id, e.id)
  }

  const products = (productsRes.data ?? []).map(p => {
    const variations = variationsByProduct.get(p.id) ?? []
    const sold90d = variations.reduce((sum, v) => sum + (soldByVariation.get(v) ?? 0), 0)
    const stocked = variations.length > 0 && variations.every(v => stockedIds.has(v))
    const status: RecipeStatus = currentRecipe.has(p.id)
      ? 'recipe'
      : stocked
        ? 'stocked'
        : pendingByProduct.has(p.id)
          ? 'pending'
          : 'missing'
    return {
      id: p.id,
      name: p.name,
      category: p.category,
      status,
      recipe_id: currentRecipe.get(p.id) ?? null,
      estimate_id: pendingByProduct.get(p.id) ?? null,
      sold_90d: sold90d,
    }
  })
  products.sort((a, b) => b.sold_90d - a.sold_90d || a.name.localeCompare(b.name))

  const needing = products.filter(p => p.status !== 'stocked')
  const covered = needing.filter(p => p.status === 'recipe')
  const soldNeeding = needing.reduce((s, p) => s + p.sold_90d, 0)
  const soldCovered = covered.reduce((s, p) => s + p.sold_90d, 0)
  const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null)

  const candidateRows = recipeIngredientRows(inventory)
  const currentFingerprint = inventoryFingerprint(candidateRows)
  const ingredients = candidateRows
    .map(i => ({
      id: i.id,
      item_name: i.item_name,
      unit_type: i.unit_type,
      unit_cost: Number(i.unit_cost ?? 0),
      content_qty: i.content_qty !== null ? Number(i.content_qty) : null,
      content_unit: i.content_unit,
    }))

  return {
    products,
    coverage: {
      products_needing_recipe: needing.length,
      products_with_recipe: covered.length,
      products_pct: pct(covered.length, needing.length),
      units_sold_90d_needing_recipe: soldNeeding,
      units_sold_90d_with_recipe: soldCovered,
      units_sold_pct: pct(soldCovered, soldNeeding),
      stocked_products: products.length - needing.length,
    },
    // MOK-262: a draft is out of date when the recipe-relevant inventory changed after it was made.
    estimates: (estimatesRes.data ?? []).map(e => ({
      ...e,
      stale: e.inventory_fingerprint !== currentFingerprint,
      empty: !Array.isArray(e.estimated_ingredients) || e.estimated_ingredients.length === 0,
      base_variation_name: planOf(e)?.base_sellable_id ? sellableName.get(planOf(e)!.base_sellable_id!) ?? null : null,
      variation_notes: planOf(e)?.notes ?? [],
      variations: (() => {
        const plan = planOf(e)
        const all = sellablesByProduct.get(e.product_id as string) ?? []
        if (all.length < 2) return []
        const opsBy = new Map((plan?.variations ?? []).map(v => [v.sellable_id, v.ops]))
        return all
          .filter(s => s.id !== plan?.base_sellable_id)
          .map(s => ({
            sellable_id: s.id,
            name: sellableName.get(s.id) || s.name,
            ops: opsBy.get(s.id) ?? [],
            has_manual_override: manualOverride.has(s.id),
          }))
      })(),
    })),
    min_inventory: { have: coreCandidateCount(candidateRows), need: MIN_RECIPE_CANDIDATES },
    ingredients,
  }
}

export type RecipeCoverage = Awaited<ReturnType<typeof loadRecipeCoverage>>
