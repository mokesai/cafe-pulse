/**
 * Approve a pending AI recipe estimate (MOK-180), shared by the approve route and the dev
 * script. Lines are checked first (tenant's own live item, supported unit, a unit that can come
 * off that item's stock); approve_ai_recipe_estimate() then ends the product's current recipe,
 * writes the new version and marks the estimate approved, in one transaction.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { validateRecipeLines } from '@/lib/cogs/recipe-lines'

export type ApproveResult =
  | { ok: true; recipeId: string; edited: boolean; lineCount: number }
  | { ok: false; status: 404 | 409 | 422 | 500; error: string; details?: string[]; promotedRecipeId?: string | null }

export async function approveEstimate(
  supabase: SupabaseClient,
  tenantId: string,
  estimateId: string,
  opts: { actorId: string | null; lines?: unknown },
): Promise<ApproveResult> {
  const edited = Array.isArray(opts.lines)

  const { data: estimate, error: fetchError } = await supabase
    .from('ai_recipe_estimates')
    .select('id, product_id, review_status, estimated_ingredients, promoted_recipe_id')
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

  const { data: recipeId, error: approveError } = await supabase.rpc('approve_ai_recipe_estimate', {
    p_tenant_id: tenantId,
    p_estimate_id: estimateId,
    p_lines: check.lines,
    p_actor_id: opts.actorId,
    p_edited: edited,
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
  }))

  return { ok: true, recipeId: recipeId as string, edited, lineCount: check.lines.length }
}
