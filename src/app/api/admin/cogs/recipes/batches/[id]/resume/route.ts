/**
 * POST /api/admin/cogs/recipes/batches/[id]/resume (MOK-181)
 *
 * Continues a running batch that stopped partway (e.g. the function hit its time limit).
 * Items are claimed one at a time, so resuming while another run is still going is harmless.
 */
import { NextRequest, NextResponse } from 'next/server'
import { requireAdminAuth, isAdminAuthSuccess } from '@/lib/admin/middleware'
import { createServiceClient } from '@/lib/supabase/server'
import { getCurrentTenantId } from '@/lib/tenant/context'
import { processEstimateBatch } from '@/lib/cogs/estimate-batches'
import { runAfterResponse } from '@/lib/cogs/run-after-response'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const WORK_BUDGET_MS = 240_000

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAdminAuth(request)
  if (!isAdminAuthSuccess(authResult)) return authResult
  const { userId } = authResult

  try {
    const { id } = await params
    const tenantId = await getCurrentTenantId()
    const supabase = createServiceClient()

    const { data: batch, error } = await supabase
      .from('ai_recipe_estimate_batches')
      .select('id, status')
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!batch) return NextResponse.json({ error: 'Batch not found' }, { status: 404 })
    if (batch.status !== 'running') {
      return NextResponse.json({ error: `Batch is ${batch.status}.` }, { status: 409 })
    }

    const deadlineMs = Date.now() + WORK_BUDGET_MS
    runAfterResponse('cogs/recipes/batches/resume', () =>
      processEstimateBatch(supabase, tenantId, id, { deadlineMs, actorId: userId }),
    )
    console.info(JSON.stringify({ tag: 'audit', action: 'cogs.ai_recipe.batch_resume', tenant_id: tenantId, actor_id: userId, batch_id: id }))
    return NextResponse.json({ batch_id: id }, { status: 202 })
  } catch (err) {
    console.error('[cogs/recipes/batches/resume] failed:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
