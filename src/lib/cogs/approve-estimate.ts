/**
 * Approve a pending AI recipe estimate (MOK-180), shared by the approve route and the dev
 * script. Lines are checked first (tenant's own live item, supported unit, a unit that can come
 * off that item's stock); approve_ai_recipe_estimate() then ends the product's current recipe,
 * writes the new version and marks the estimate approved, in one transaction.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { validateRecipeLines } from '@/lib/cogs/recipe-lines'
import { parseVariationPlan, type VariationOp } from '@/lib/cogs/variation-changes'

/** A variation's changes as the reviewer approves them (MOK-261). */
export type ApprovedVariation = { sellable_id: string; ops: unknown[]; replace_manual?: boolean }

export type ApproveResult =
  | { ok: true; recipeId: string; edited: boolean; lineCount: number; variationsWritten: number; manualKept: string[] }
  | { ok: false; status: 404 | 409 | 422 | 500; error: string; details?: string[]; promotedRecipeId?: string | null }

export async function approveEstimate(
  supabase: SupabaseClient,
  tenantId: string,
  estimateId: string,
  opts: { actorId: string | null; lines?: unknown; variations?: unknown },
): Promise<ApproveResult> {
  const edited = Array.isArray(opts.lines)

  const { data: estimate, error: fetchError } = await supabase
    .from('ai_recipe_estimates')
    .select('id, product_id, review_status, estimated_ingredients, promoted_recipe_id, variation_changes')
    .eq('id', estimateId)
    .eq('tenant_id', tenantId)
    .maybeSingle()

  if (fetchError) return { ok: false, status: 500, error: fetchError.message }
  if (!estimate) return { ok: false, status: 404, error: 'Estimate not found' }
  if (estimate.review_status === 'approved') {
    return { ok: false, status: 409, error: 'Estimate is already approved', promotedRecipeId: estimate.promoted_recipe_id }
  }
  if (estimate.review_status === 'rejected') {
    return { ok: false, status: 409, error: 'Cannot approve a rejected estimate. Generate a new estimate first.' }
  }
  if (!estimate.product_id) {
    return { ok: false, status: 422, error: 'This estimate is not linked to a product. Generate a new estimate.' }
  }

  const check = await validateRecipeLines(supabase, tenantId, edited ? opts.lines : estimate.estimated_ingredients)
  if (!check.ok) {
    return { ok: false, status: 422, error: 'Fix these recipe lines before approving.', details: check.errors }
  }

  const vars = await checkVariations(supabase, tenantId, estimate.product_id, check.lines, opts.variations ?? storedVariations(estimate.variation_changes))
  if (!vars.ok) {
    return { ok: false, status: 422, error: 'Fix these variation changes before approving.', details: vars.errors }
  }

  const { data: recipeId, error: approveError } = await supabase.rpc('approve_ai_recipe_estimate_with_variations', {
    p_tenant_id: tenantId,
    p_estimate_id: estimateId,
    p_lines: check.lines,
    p_actor_id: opts.actorId,
    p_edited: edited || opts.variations !== undefined,
    p_variations: vars.write,
  })
  if (approveError) {
    if (/estimate_not_pending/.test(approveError.message)) {
      return { ok: false, status: 409, error: 'Estimate is no longer pending.' }
    }
    return { ok: false, status: 500, error: approveError.message }
  }

  console.info(JSON.stringify({
    tag: 'audit',
    action: 'cogs.ai_recipe.approve',
    tenant_id: tenantId,
    actor_id: opts.actorId,
    estimate_id: estimateId,
    product_id: estimate.product_id,
    recipe_id: recipeId,
    edited,
    line_count: check.lines.length,
    variations_written: vars.write.length,
    manual_overrides_kept: vars.manualKept,
    manual_overrides_replaced: vars.manualReplaced,
  }))

  return { ok: true, recipeId: recipeId as string, edited, lineCount: check.lines.length, variationsWritten: vars.write.length, manualKept: vars.manualKept }
}

function storedVariations(raw: unknown): ApprovedVariation[] {
  const v = (raw ?? {}) as { variations?: Array<{ sellable_id: string; ops: unknown[] }> }
  return (v.variations ?? []).map(x => ({ sellable_id: x.sellable_id, ops: x.ops }))
}

type VariationCheck =
  | { ok: true; write: Array<{ sellable_id: string; ops: VariationOp[] }>; manualKept: string[]; manualReplaced: string[] }
  | { ok: false; errors: string[] }

/**
 * Check the variation changes against the approved base lines and the tenant's data (MOK-261):
 * each variation is one of this product's sellables; each item is the tenant's live stock; an
 * amount's unit can come off that item's stock. A variation with a hand-entered override in
 * effect keeps it unless the reviewer chose to replace it.
 */
async function checkVariations(
  supabase: SupabaseClient,
  tenantId: string,
  productId: string,
  baseLines: Array<{ inventory_item_id: string; qty: number; unit: string }>,
  raw: unknown,
): Promise<VariationCheck> {
  const baseItemIds = baseLines.map(l => l.inventory_item_id)
  const list = (Array.isArray(raw) ? raw : []) as ApprovedVariation[]
  if (list.length === 0) return { ok: true, write: [], manualKept: [], manualReplaced: [] }

  const { data: sellables, error } = await supabase
    .from('cogs_sellables')
    .select('id, name')
    .eq('tenant_id', tenantId)
    .eq('product_id', productId)
  if (error) throw new Error(error.message)

  const itemIds = [...new Set(list.flatMap(v => (Array.isArray(v.ops) ? v.ops : []).flatMap(o => {
    const r = (o ?? {}) as Record<string, unknown>
    return [r.target_inventory_item_id, r.new_inventory_item_id].filter((x): x is string => typeof x === 'string')
  })))]
  let liveIds: string[] = []
  if (itemIds.length) {
    const { data: items, error: itemsError } = await supabase
      .from('inventory_items').select('id').eq('tenant_id', tenantId).is('deleted_at', null).in('id', itemIds)
    if (itemsError) throw new Error(itemsError.message)
    liveIds = (items ?? []).map(i => i.id as string)
  }

  const { plan, dropped } = parseVariationPlan(
    { variations: list.map(v => ({ sellable_id: v.sellable_id, ops: v.ops })) },
    { sellables: (sellables ?? []) as Array<{ id: string; name: string }>, allowedItemIds: new Set(liveIds), baseItemIds: new Set(baseItemIds) },
  )
  const errors = [...dropped]

  for (const v of plan.variations) {
    for (const o of v.ops) {
      if (o.qty === null || !o.unit) continue
      const c = await validateRecipeLines(supabase, tenantId, [{ inventory_item_id: o.new_inventory_item_id, qty: o.qty, unit: o.unit }])
      if (!c.ok) errors.push(...c.errors.map(e => `${v.name}: ${e.replace(/^Line 1 ?/, '')}`))
    }
  }
  // The sale-time resolver treats "add" of an item already in the recipe as "set to". An AI
  // "add" means "on top of", so it becomes a scale on that item (same unit only).
  for (const v of plan.variations) {
    const running = new Map(baseLines.map(l => [l.inventory_item_id, { qty: l.qty, unit: l.unit }]))
    v.ops = v.ops.map(o => {
      if (o.op_type === 'multiplier') {
        for (const [id, line] of running) if (!o.target_inventory_item_id || o.target_inventory_item_id === id) line.qty *= o.multiplier ?? 1
        return o
      }
      if (o.op_type === 'remove') { running.delete(o.target_inventory_item_id ?? ''); return o }
      if (o.op_type === 'replace') {
        const base = running.get(o.target_inventory_item_id ?? '')
        running.delete(o.target_inventory_item_id ?? '')
        running.set(o.new_inventory_item_id ?? '', { qty: o.qty ?? base?.qty ?? 0, unit: o.unit ?? base?.unit ?? 'each' })
        return o
      }
      const existing = running.get(o.new_inventory_item_id ?? '')
      if (!existing) { running.set(o.new_inventory_item_id ?? '', { qty: o.qty ?? 0, unit: o.unit ?? 'each' }); return o }
      if (existing.unit !== o.unit || existing.qty <= 0) {
        errors.push(`${v.name}: add ${o.unit} of an item the recipe already has in ${existing.unit}; use ${existing.unit}.`)
        return o
      }
      const multiplier = (existing.qty + (o.qty ?? 0)) / existing.qty
      existing.qty += o.qty ?? 0
      return { op_type: 'multiplier' as const, target_inventory_item_id: o.new_inventory_item_id, new_inventory_item_id: null, qty: null, unit: null, multiplier }
    })
  }
  if (errors.length) return { ok: false, errors }

  const now = new Date().toISOString()
  const { data: active, error: activeError } = await supabase
    .from('cogs_sellable_recipe_overrides')
    .select('sellable_id, notes, effective_to')
    .eq('tenant_id', tenantId)
    .in('sellable_id', plan.variations.map(v => v.sellable_id))
    .lte('effective_from', now)
  if (activeError) throw new Error(activeError.message)
  const manual = new Set(
    (active ?? [])
      .filter(o => (!o.effective_to || o.effective_to > now) && !String(o.notes ?? '').startsWith('AI-estimated'))
      .map(o => o.sellable_id as string),
  )
  const replaceManual = new Set(list.filter(v => v.replace_manual === true).map(v => v.sellable_id))

  const write = plan.variations.filter(v => !manual.has(v.sellable_id) || replaceManual.has(v.sellable_id))
  return {
    ok: true,
    write: write.map(v => ({ sellable_id: v.sellable_id, ops: v.ops })),
    manualKept: plan.variations.filter(v => manual.has(v.sellable_id) && !replaceManual.has(v.sellable_id)).map(v => v.sellable_id),
    manualReplaced: write.filter(v => manual.has(v.sellable_id)).map(v => v.sellable_id),
  }
}
