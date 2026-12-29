/**
 * POST /api/admin/cogs/recipes/[id]/approve
 *
 * Promotes a pending AI recipe estimate to an approved recipe for its product.
 * Body (optional): { approved_ingredients: [{ inventory_item_id, qty | quantity, unit, loss_pct? }] }
 * — the operator's edited lines. Without it the AI's lines are used as they are.
 * variations (optional, MOK-261): [{ sellable_id, ops, replace_manual? }] — the per-variation changes
 * as reviewed. Without it the draft's own changes are used. A variation with a hand-entered override
 * keeps it unless replace_manual is true.
 * See approveEstimate() for the checks and the single-transaction write (MOK-180).
 */

import { NextRequest, NextResponse } from 'next/server'
import { requireAdminAuth, isAdminAuthSuccess } from '@/lib/admin/middleware'
import { createServiceClient } from '@/lib/supabase/server'
import { getCurrentTenantId } from '@/lib/tenant/context'
import { approveEstimate } from '@/lib/cogs/approve-estimate'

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
    const body = (await request.json().catch(() => ({}))) as { approved_ingredients?: unknown; variations?: unknown }

    const result = await approveEstimate(createServiceClient(), tenantId, id, {
      actorId: userId,
      lines: body.approved_ingredients,
      variations: body.variations,
    })

    if (!result.ok) {
      return NextResponse.json(
        {
          error: result.error,
          ...(result.details ? { details: result.details } : {}),
          ...(result.promotedRecipeId ? { promoted_recipe_id: result.promotedRecipeId } : {}),
        },
        { status: result.status }
      )
    }
    return NextResponse.json({
      success: true,
      promoted_recipe_id: result.recipeId,
      variations_written: result.variationsWritten,
      manual_overrides_kept: result.manualKept,
    })
  } catch (err) {
    console.error('[cogs/recipes/approve] Unexpected error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
