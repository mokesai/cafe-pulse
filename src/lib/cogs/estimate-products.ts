/**
 * Estimate recipes for products with the AI and save them as pending estimates (MOK-180/181).
 *
 * Shared by POST /api/admin/cogs/recipes/generate, the background batch, and the dev script.
 * Never writes recipes: an operator approves each estimate. Products that already have a recipe
 * or a pending estimate are skipped unless `force` is set, so re-running never pays twice.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  generateRecipeEstimates,
  type InventoryItemCandidate,
  type SquareProductInput,
} from '@/lib/cogs/ai-recipe-service'
import { recipeIngredientRows } from '@/lib/cogs/ingredient-candidates'
import { assertEnoughInventory, inventoryFingerprint, selectCandidatesForProduct } from '@/lib/cogs/draft-inputs'

export type SkipReason = 'has_recipe' | 'has_pending_estimate' | 'not_found'

export type SavedEstimate = {
  id: string
  product_id: string | null
  square_product_id: string
  product_name: string
  estimated_ingredients: unknown[]
  ai_model: string | null
  ai_confidence: number | null
  ai_reasoning: string | null
  review_status: string
  generated_at: string
  variation_changes?: unknown
}

export type EstimateProductsResult = {
  estimates: SavedEstimate[]
  skipped: Array<{ id: string; name: string | null; reason: SkipReason }>
  /** Products the AI call failed for (saved with no lines and the error as reasoning). */
  failed: string[]
}

/** Live inventory rows a recipe may use, shaped for the AI prompt. */
export async function loadIngredientCandidates(
  supabase: SupabaseClient,
  tenantId: string,
): Promise<InventoryItemCandidate[]> {
  const { data, error } = await supabase
    .from('inventory_items')
    .select('id, item_name, unit_type, unit_cost, is_ingredient, item_type, pack_size, square_item_id, square_variation_id, content_qty, content_unit')
    .eq('tenant_id', tenantId)
    .is('deleted_at', null)
    .order('item_name', { ascending: true })
  if (error) throw new Error(error.message)

  return recipeIngredientRows(data ?? []).map(item => ({
    id: item.id as string,
    item_name: item.item_name as string,
    unit_type: (item.unit_type as string) || 'each',
    unit_cost: Number(item.unit_cost ?? 0),
    is_ingredient: Boolean(item.is_ingredient) || item.item_type === 'ingredient',
    item_type: (item.item_type as string | null) ?? null,
    content_qty: item.content_qty !== null && item.content_qty !== undefined ? Number(item.content_qty) : null,
    content_unit: (item.content_unit as string | null) ?? null,
  }))
}

export async function estimateProducts(
  supabase: SupabaseClient,
  tenantId: string,
  productIds: string[],
  opts: { force?: boolean; actorId?: string | null; candidates?: InventoryItemCandidate[] } = {},
): Promise<EstimateProductsResult> {
  const result: EstimateProductsResult = { estimates: [], skipped: [], failed: [] }
  if (productIds.length === 0) return result

  const { data: products, error: productsError } = await supabase
    .from('cogs_products')
    .select('id, square_item_id, name, category')
    .eq('tenant_id', tenantId)
    .in('id', productIds)
  if (productsError) throw new Error(productsError.message)

  const found = new Set((products ?? []).map(p => p.id as string))
  for (const id of productIds) {
    if (!found.has(id)) result.skipped.push({ id, name: null, reason: 'not_found' })
  }

  let toEstimate = products ?? []
  if (!opts.force && toEstimate.length > 0) {
    const ids = toEstimate.map(p => p.id as string)
    const [recipes, pending] = await Promise.all([
      supabase.from('cogs_product_recipes').select('product_id').eq('tenant_id', tenantId).in('product_id', ids),
      supabase
        .from('ai_recipe_estimates')
        .select('product_id')
        .eq('tenant_id', tenantId)
        .in('product_id', ids)
        .in('review_status', ['pending', 'edited']),
    ])
    if (recipes.error) throw new Error(recipes.error.message)
    if (pending.error) throw new Error(pending.error.message)
    const hasRecipe = new Set((recipes.data ?? []).map(r => r.product_id as string))
    const hasPending = new Set((pending.data ?? []).map(r => r.product_id as string))
    toEstimate = toEstimate.filter(p => {
      const reason: SkipReason | null = hasRecipe.has(p.id) ? 'has_recipe' : hasPending.has(p.id) ? 'has_pending_estimate' : null
      if (reason) result.skipped.push({ id: p.id, name: p.name, reason })
      return !reason
    })
  }
  if (toEstimate.length === 0) return result

  const candidates = opts.candidates ?? (await loadIngredientCandidates(supabase, tenantId))
  // MOK-262: too little inventory makes empty drafts; refuse before paying for AI calls.
  assertEnoughInventory(candidates)
  const fingerprint = inventoryFingerprint(candidates)
  const inputs: SquareProductInput[] = toEstimate.map(p => ({
    id: p.id as string,
    square_item_id: p.square_item_id as string,
    name: p.name as string,
    category: p.category as string | null,
  }))
  const squareIdByProduct = new Map(toEstimate.map(p => [p.id as string, p.square_item_id as string]))

  // MOK-261: each product's variations (sizes, packs, flavours), so the AI can propose changes per variation.
  const { data: sellables, error: sellablesError } = await supabase
    .from('cogs_sellables')
    .select('id, product_id, name')
    .eq('tenant_id', tenantId)
    .eq('is_active', true)
    .in('product_id', toEstimate.map(p => p.id as string))
    .order('name', { ascending: true })
  if (sellablesError) throw new Error(sellablesError.message)
  for (const input of inputs) {
    input.variations = (sellables ?? [])
      .filter(v => v.product_id === input.id)
      .map(v => ({ id: v.id as string, name: (v.name as string) || 'Variation' }))
  }

  // Each product sees ingredients, supplies and the prepackaged items that match its name.
  const aiResults: Awaited<ReturnType<typeof generateRecipeEstimates>> = []
  for (const input of inputs) {
    aiResults.push(...(await generateRecipeEstimates([input], selectCandidatesForProduct(candidates, input))))
  }
  for (const r of aiResults) {
    if (r.estimates.length === 0 && r.overall_confidence === 0 && r.ai_reasoning?.startsWith('Error generating estimate')) {
      result.failed.push(r.product_id)
    }
  }

  const rows = aiResults
    .filter(r => !result.failed.includes(r.product_id))
    .map(r => ({
      tenant_id: tenantId,
      product_id: r.product_id,
      square_product_id: squareIdByProduct.get(r.product_id) ?? r.product_id,
      product_name: r.product_name,
      estimated_ingredients: r.estimates.map(e => ({
        inventory_item_id: e.inventory_item_id,
        item_name: e.item_name,
        quantity: e.quantity,
        unit: e.unit,
        confidence: e.confidence,
        notes: e.notes,
      })),
      ai_model: r.ai_model,
      ai_confidence: r.overall_confidence,
      ai_reasoning: r.ai_reasoning ?? null,
      inventory_fingerprint: fingerprint,
      variation_changes: r.variation_plan
        ? { ...r.variation_plan, notes: r.variation_notes ?? [] }
        : null,
      review_status: 'pending',
      reviewed_by: null,
      reviewed_at: null,
      review_notes: null,
      approved_ingredients: null,
      promoted_recipe_id: null,
      generated_at: new Date().toISOString(),
    }))

  if (rows.length > 0) {
    const { data: saved, error: upsertError } = await supabase
      .from('ai_recipe_estimates')
      .upsert(rows, { onConflict: 'tenant_id,square_product_id', ignoreDuplicates: false })
      .select('id, product_id, square_product_id, product_name, estimated_ingredients, ai_model, ai_confidence, ai_reasoning, review_status, generated_at, variation_changes')
    if (upsertError) throw new Error(upsertError.message)
    result.estimates = (saved ?? []) as SavedEstimate[]
  }

  console.info(JSON.stringify({
    tag: 'audit',
    action: 'cogs.ai_recipe.generate',
    tenant_id: tenantId,
    actor_id: opts.actorId ?? null,
    product_ids: toEstimate.map(p => p.id),
    estimate_ids: result.estimates.map(e => e.id),
    failed_product_ids: result.failed,
    model: aiResults[0]?.ai_model ?? null,
    confidences: aiResults.map(r => r.overall_confidence),
  }))

  return result
}
