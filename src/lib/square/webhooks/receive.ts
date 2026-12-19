import { after, NextResponse } from 'next/server'

import { createServiceClient } from '@/lib/supabase/server'
import { getTenantSquareConfig, resolveTenantFromMerchantId } from '@/lib/square/config'

import { enqueueSquareWebhookJob, processSquareWebhookJobs, type SquareWebhookEventType } from './queue'
import { candidateNotificationUrls, isValidSquareSignature, SQUARE_SIGNATURE_HEADER } from './signature'

/**
 * MOK-106: what both Square webhook routes do. Verify the signature, save the
 * event, and answer within a second. The sync runs after the response.
 *
 * SQUARE_WEBHOOK_MODE=inline runs the sync before answering instead, as the
 * routes did before MOK-106. It's a fallback, not the normal setting.
 */
export async function receiveSquareWebhook(
  request: Request,
  opts: { path: string; eventTypes: SquareWebhookEventType[] },
): Promise<NextResponse> {
  const rawBody = await request.text()

  let event: { event_id?: unknown; type?: unknown; merchant_id?: unknown }
  try {
    event = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const merchantId = typeof event.merchant_id === 'string' ? event.merchant_id : ''
  const tenantId = merchantId ? await resolveTenantFromMerchantId(merchantId) : null
  if (!tenantId) {
    console.warn(`[square-webhook] unknown merchant on ${opts.path}`)
    return NextResponse.json({ success: false, message: 'Unknown merchant' }, { status: 200 })
  }

  const config = await getTenantSquareConfig(tenantId)
  if (!config) {
    console.warn(`[square-webhook] tenant=${tenantId} has no Square configuration`)
    return NextResponse.json({ success: false, message: 'Tenant not configured' }, { status: 200 })
  }

  // Fail closed: without a signature key nobody can prove the request came
  // from Square. SQUARE_WEBHOOK_ALLOW_UNSIGNED=true is for local development only.
  const allowUnsigned = process.env.SQUARE_WEBHOOK_ALLOW_UNSIGNED === 'true'
  if (!config.webhookSignatureKey) {
    if (!allowUnsigned) {
      console.error(`[square-webhook] tenant=${tenantId} has no webhook signature key; rejecting`)
      return NextResponse.json({ error: 'Webhook signature key not configured' }, { status: 401 })
    }
  } else if (
    !isValidSquareSignature({
      rawBody,
      signature: request.headers.get(SQUARE_SIGNATURE_HEADER),
      signatureKey: config.webhookSignatureKey,
      notificationUrls: candidateNotificationUrls(request, opts.path),
    })
  ) {
    console.error(`[square-webhook] invalid signature for tenant=${tenantId} on ${opts.path}`)
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  const eventType = opts.eventTypes.find((t) => t === event.type)
  if (!eventType) {
    return NextResponse.json({ success: true, message: `Ignored event type ${String(event.type)}` }, { status: 200 })
  }
  if (typeof event.event_id !== 'string' || !event.event_id) {
    return NextResponse.json({ error: 'Missing event_id' }, { status: 400 })
  }

  // If saving fails, answer 500 so Square sends the event again.
  const { jobId, duplicate } = await enqueueSquareWebhookJob(createServiceClient(), {
    tenantId,
    eventId: event.event_id,
    eventType,
    payload: event,
  })

  if (process.env.SQUARE_WEBHOOK_MODE === 'inline') {
    const summary = await processSquareWebhookJobs({ tenantId })
    return NextResponse.json({ success: true, event_id: event.event_id, job_id: jobId, duplicate, summary })
  }

  if (!duplicate) startWorkerAfterResponse(tenantId)
  return NextResponse.json({ success: true, queued: !duplicate, duplicate, event_id: event.event_id, job_id: jobId })
}

/**
 * Run this tenant's due jobs once the response has been sent. Outside a
 * Next.js request (tests, scripts) after() throws; the every-minute pg_cron
 * job picks the event up instead.
 */
function startWorkerAfterResponse(tenantId: string) {
  try {
    after(async () => {
      try {
        await processSquareWebhookJobs({ tenantId })
      } catch (err) {
        console.error(`[square-webhook] background run failed for tenant=${tenantId}:`, err)
      }
    })
  } catch {
    console.warn('[square-webhook] not in a request scope; leaving the job for the scheduled worker')
  }
}
