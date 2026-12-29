/**
 * POST /api/admin/cogs/recipes/generate
 *
 * Body: { product_ids: string[] (max 10), force?: boolean }
 * Asks the AI for recipe estimates and saves them as pending, for an operator to approve
 * (POST /api/admin/cogs/recipes/[id]/approve). Never writes recipes.
 * Products with a recipe or a pending estimate are skipped unless force is set (MOK-181).
 */

import { NextRequest, NextResponse } from 'next/server'
import { requireAdminAuth, isAdminAuthSuccess } from '@/lib/admin/middleware'
import { createServiceClient } from '@/lib/supabase/server'
import { getCurrentTenantId } from '@/lib/tenant/context'
import { estimateProducts } from '@/lib/cogs/estimate-products'
import { InsufficientInventoryError } from '@/lib/cogs/draft-inputs'

function isStringArray(val: unknown): val is string[] {
  return Array.isArray(val) && val.every(v => typeof v === 'string')
}

/** Most products one request may estimate; each is one AI call (~5-20 s). */
const MAX_PRODUCTS_PER_REQUEST = 10
export const maxDuration = 300

export async function POST(request: NextRequest) {
  try {
    const authResult = await requireAdminAuth(request)
    if (!isAdminAuthSuccess(authResult)) return authResult
    const { userId } = authResult

    const tenantId = await getCurrentTenantId()
    const supabase = createServiceClient()

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
    }

    const { product_ids, force } = body as { product_ids?: unknown; force?: unknown }
    if (!isStringArray(product_ids) || product_ids.length === 0) {
      return NextResponse.json({ error: 'product_ids must be a non-empty array of strings' }, { status: 400 })
    }
    if (product_ids.length > MAX_PRODUCTS_PER_REQUEST) {
      return NextResponse.json({ error: `Estimate at most ${MAX_PRODUCTS_PER_REQUEST} products at a time.` }, { status: 400 })
    }

    const result = await estimateProducts(supabase, tenantId, product_ids, { force: force === true, actorId: userId })
    if (result.skipped.length === product_ids.length && result.skipped.every(s => s.reason === 'not_found')) {
      return NextResponse.json({ error: 'No matching products found for the provided product_ids' }, { status: 404 })
    }

    const data = result.estimates.map(row => ({
      ...row,
      is_ai_estimated: true,
      estimated_ingredients: (row.estimated_ingredients ?? []).map(ing => ({ ...(ing as object), is_ai_estimated: true })),
    }))

    return NextResponse.json({
      success: true,
      data,
      generated_count: data.length,
      skipped: result.skipped,
      failed: result.failed,
    })
  } catch (err) {
    if (err instanceof InsufficientInventoryError) {
      return NextResponse.json({ error: err.message }, { status: 422 })
    }
    console.error('[cogs/recipes/generate] Unexpected error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
