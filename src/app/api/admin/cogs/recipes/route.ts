/**
 * GET /api/admin/cogs/recipes — recipe coverage and the AI estimate review queue (MOK-180).
 *
 * Returns, for the caller's tenant:
 * - products: every active product with its recipe status
 *     recipe  — has an approved recipe in effect now
 *     pending — no recipe, an AI estimate is waiting for review
 *     stocked — sold as a stocked item (its variation is linked to a non-prepared inventory row),
 *               so the sale takes stock directly and no recipe is needed
 *     missing — needs a recipe
 *   plus units sold in the last 90 days, so the busiest gaps can be filled first;
 * - coverage: products and units sold that have a recipe, out of those that need one;
 * - estimates: pending estimates with their lines;
 * - ingredients: live single inventory rows a recipe line can use.
 */
import { NextRequest, NextResponse } from 'next/server'
import { requireAdminAuth, isAdminAuthSuccess } from '@/lib/admin/middleware'
import { createServiceClient } from '@/lib/supabase/server'
import { getCurrentTenantId } from '@/lib/tenant/context'
import { loadRecipeCoverage } from '@/lib/cogs/recipe-coverage'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const authResult = await requireAdminAuth(request)
  if (!isAdminAuthSuccess(authResult)) return authResult

  try {
    const tenantId = await getCurrentTenantId()
    return NextResponse.json(await loadRecipeCoverage(createServiceClient(), tenantId))
  } catch (err) {
    console.error('[cogs/recipes] Unexpected error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
