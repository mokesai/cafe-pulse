import { NextRequest, NextResponse } from 'next/server'

import { secretsMatch } from '@/lib/security/secret-compare'
import { processSquareWebhookJobs } from '@/lib/square/webhooks/queue'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/**
 * MOK-106: run due Square webhook jobs. Called by pg_cron every minute while
 * jobs are due (kick_square_webhook_worker), with
 * `Authorization: Bearer ${SQUARE_WEBHOOK_WORKER_SECRET}`.
 * Optional `?tenant_id=` limits the run to one tenant (used by tests).
 */
export async function POST(request: NextRequest) {
  const expected = process.env.SQUARE_WEBHOOK_WORKER_SECRET
  const provided = request.headers.get('authorization')?.replace(/^Bearer /, '')
  if (!expected) {
    console.error('[square-webhook] SQUARE_WEBHOOK_WORKER_SECRET is not set; rejecting worker call')
  }
  if (!secretsMatch(provided, expected)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const tenantId = new URL(request.url).searchParams.get('tenant_id') ?? undefined
  const summary = await processSquareWebhookJobs({ tenantId, deadlineMs: 240_000 })
  return NextResponse.json({ success: true, ...summary })
}
