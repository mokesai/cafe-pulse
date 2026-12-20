/**
 * POST /api/admin/cogs/recipes/[id]/approve
 *
 * Promotes a pending ai_recipe_estimates row to an approved recipe for its product.
 * Body (optional): { approved_ingredients: [{ inventory_item_id, qty | quantity, unit, loss_pct? }] }
 * — the operator's edited lines. Without it the AI's lines are used as they are.
 *
 * Every line is checked first (tenant's own live item, supported unit, a unit that can come off
 * that item's stock). approve_ai_recipe_estimate() then, in one transaction, ends the product's
 * current recipe, writes the new recipe and lines, and marks the estimate approved (MOK-180).
 */

import { NextRequest, NextResponse } from 'next/server'
import { requireAdminAuth, isAdminAuthSuccess } from '@/lib/admin/middleware'
import { createServiceClient } from '@/lib/supabase/server'
import { getCurrentTenantId } from '@/lib/tenant/context'
import { validateRecipeLines } from '@/lib/cogs/recipe-lines'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authResult = await requireAdminAuth(request)
    if (!isAdminAuthSuccess(authResult)) return authResult
    const { userId } = authResult

    const { id } = await params
    if (!id) {
      return NextResponse.json({ error: 'Missing estimate id' }, { status: 400 })
    }

    const tenantId = await getCurrentTenantId()
    const supabase = createServiceClient()

    const body = (await request.json().catch(() => ({}))) as { approved_ingredients?: unknown }
    const edited = Array.isArray(body.approved_ingredients)

    const { data: estimate, error: fetchError } = await supabase
      .from('ai_recipe_estimates')
      .select('id, product_id, product_name, review_status, estimated_ingredients, promoted_recipe_id')
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .maybeSingle()

    if (fetchError) {
      return NextResponse.json({ error: fetchError.message }, { status: 500 })
    }
    if (!estimate) {
      return NextResponse.json({ error: 'Estimate not found' }, { status: 404 })
    }
    if (estimate.review_status === 'approved') {
      return NextResponse.json(
        { error: 'Estimate is already approved', promoted_recipe_id: estimate.promoted_recipe_id },
        { status: 409 }
      )
    }
    if (estimate.review_status === 'rejected') {
      return NextResponse.json(
        { error: 'Cannot approve a rejected estimate. Generate a new estimate first.' },
        { status: 409 }
      )
    }
    if (!estimate.product_id) {
      return NextResponse.json(
        { error: 'This estimate is not linked to a product. Generate a new estimate.' },
        { status: 422 }
      )
    }

    const rawLines = edited ? body.approved_ingredients : estimate.estimated_ingredients
    const check = await validateRecipeLines(supabase, tenantId, rawLines)
    if (!check.ok) {
      return NextResponse.json(
        { error: 'Fix these recipe lines before approving.', details: check.errors },
        { status: 422 }
      )
    }

    const { data: recipeId, error: approveError } = await supabase.rpc('approve_ai_recipe_estimate', {
      p_tenant_id: tenantId,
      p_estimate_id: id,
      p_lines: check.lines,
      p_actor_id: userId,
      p_edited: edited,
    })

    if (approveError) {
      if (/estimate_not_pending/.test(approveError.message)) {
        return NextResponse.json({ error: 'Estimate is no longer pending.' }, { status: 409 })
      }
      return NextResponse.json({ error: approveError.message }, { status: 500 })
    }

    console.info(JSON.stringify({
      tag: 'audit',
      action: 'cogs.ai_recipe.approve',
      tenant_id: tenantId,
      actor_id: userId,
      estimate_id: id,
      product_id: estimate.product_id,
      recipe_id: recipeId,
      edited,
      line_count: check.lines.length,
    }))

    return NextResponse.json({ success: true, promoted_recipe_id: recipeId })
  } catch (err) {
    console.error('[cogs/recipes/approve] Unexpected error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
