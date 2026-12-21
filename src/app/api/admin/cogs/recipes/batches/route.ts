/**
 * AI recipe estimate batches (MOK-181).
 *
 * GET  — the tenant's latest batch and its progress ({ batch: null } when there is none).
 * POST — { limit?: number (1-25), dry_run?: boolean }
 *        dry_run: the products a batch would take and its estimated cost, nothing written.
 *        Otherwise queues the batch and estimates it in the background after responding.
 *        409 when a batch is already running, 429 at the daily limit, 422 when nothing is missing.
 */
import { NextRequest, NextResponse } from 'next/server'
import { requireAdminAuth, isAdminAuthSuccess } from '@/lib/admin/middleware'
import { createServiceClient } from '@/lib/supabase/server'
import { getCurrentTenantId } from '@/lib/tenant/context'
import { createEstimateBatch, latestBatchStatus, processEstimateBatch } from '@/lib/cogs/estimate-batches'
import { runAfterResponse } from '@/lib/cogs/run-after-response'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** Stop claiming new products with enough time left to finish the one in flight. */
const WORK_BUDGET_MS = 240_000

export async function GET(request: NextRequest) {
  const authResult = await requireAdminAuth(request)
  if (!isAdminAuthSuccess(authResult)) return authResult
  try {
    const tenantId = await getCurrentTenantId()
    return NextResponse.json({ batch: await latestBatchStatus(createServiceClient(), tenantId) })
  } catch (err) {
    console.error('[cogs/recipes/batches] GET failed:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const authResult = await requireAdminAuth(request)
  if (!isAdminAuthSuccess(authResult)) return authResult
  const { userId } = authResult

  try {
    const tenantId = await getCurrentTenantId()
    const supabase = createServiceClient()
    const body = (await request.json().catch(() => ({}))) as { limit?: unknown; dry_run?: unknown }
    const limit = body.limit === undefined ? undefined : Number(body.limit)
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 25)) {
      return NextResponse.json({ error: 'limit must be a whole number from 1 to 25' }, { status: 400 })
    }

    const result = await createEstimateBatch(supabase, tenantId, { actorId: userId, limit, dryRun: body.dry_run === true })
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, preview: result.preview ?? null, batch_id: result.batchId ?? null },
        { status: result.status },
      )
    }
    if (result.dryRun) return NextResponse.json({ preview: result.preview })

    const batchId = result.batchId
    const deadlineMs = Date.now() + WORK_BUDGET_MS
    runAfterResponse('cogs/recipes/batches', () =>
      processEstimateBatch(supabase, tenantId, batchId, { deadlineMs, actorId: userId }),
    )
    return NextResponse.json({ batch_id: batchId, preview: result.preview }, { status: 202 })
  } catch (err) {
    console.error('[cogs/recipes/batches] POST failed:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
