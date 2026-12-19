/**
 * MOK-106: background queue for Square webhooks.
 *
 * The webhook routes save events with enqueueSquareWebhookJob and answer
 * Square at once. processSquareWebhookJobs runs them: right after the
 * response, and from /api/internal/square-webhooks/process, which pg_cron
 * calls every minute while jobs are due (see the 20261218120000 migration).
 */
import { createServiceClient } from '@/lib/supabase/server'
import { getTenantSquareConfig } from '@/lib/square/config'
import type { SquareConfig } from '@/lib/square/types'

import { runCatalogSync } from './catalog-sync'
import { processInventoryUpdates, type SquareInventoryWebhookEvent } from './inventory-sync'

export const CATALOG_EVENT = 'catalog.version.updated'
export const INVENTORY_EVENT = 'inventory.count.updated'
export type SquareWebhookEventType = typeof CATALOG_EVENT | typeof INVENTORY_EVENT

export interface SquareWebhookJob {
  id: string
  tenant_id: string
  event_id: string
  event_type: string
  payload: Record<string, unknown>
  status: 'pending' | 'processing' | 'done' | 'dead'
  attempts: number
  max_attempts: number
  next_attempt_at: string
  received_at: string
  last_error: string | null
}

type ServiceClient = ReturnType<typeof createServiceClient>

/** A failure that retrying won't fix; the job goes straight to dead. */
export class PermanentJobError extends Error {}

/** Minutes to wait before retry n (1-based): 1, 2, 4, 8, 16, capped at 60. */
export function retryDelayMinutes(failedAttempts: number): number {
  return Math.min(60, 2 ** Math.max(0, failedAttempts - 1))
}

/** One JSON log line per state change, with tenant, actor and action. */
export function logJob(action: string, job: Pick<SquareWebhookJob, 'id' | 'tenant_id' | 'event_id' | 'event_type'>, extra: Record<string, unknown> = {}) {
  console.log(
    JSON.stringify({
      source: 'square-webhook',
      actor: 'square-webhook-worker',
      action,
      tenant_id: job.tenant_id,
      job_id: job.id,
      event_id: job.event_id,
      event_type: job.event_type,
      ...extra,
    }),
  )
}

/**
 * Save an event for background processing. Returns false when this tenant
 * already has the event (Square resends events it didn't get a 2xx for).
 */
export async function enqueueSquareWebhookJob(
  supabase: ServiceClient,
  job: { tenantId: string; eventId: string; eventType: SquareWebhookEventType; payload: unknown },
): Promise<{ jobId: string | null; duplicate: boolean }> {
  const { data, error } = await supabase
    .from('square_webhook_jobs')
    .upsert(
      {
        tenant_id: job.tenantId,
        event_id: job.eventId,
        event_type: job.eventType,
        payload: job.payload,
      },
      { onConflict: 'tenant_id,event_id', ignoreDuplicates: true },
    )
    .select('id')

  if (error) throw new Error(`Failed to queue Square webhook: ${error.message}`)
  const jobId = data?.[0]?.id ?? null
  if (jobId) {
    logJob('queued', { id: jobId, tenant_id: job.tenantId, event_id: job.eventId, event_type: job.eventType })
  }
  return { jobId, duplicate: !jobId }
}

async function runJob(job: SquareWebhookJob) {
  const config: SquareConfig | null = await getTenantSquareConfig(job.tenant_id)
  if (!config) throw new PermanentJobError('Tenant has no Square configuration')

  if (job.event_type === CATALOG_EVENT) {
    return runCatalogSync(job.tenant_id, config)
  }

  if (job.event_type === INVENTORY_EVENT) {
    const event = job.payload as unknown as SquareInventoryWebhookEvent
    const counts = event?.data?.object?.inventory_counts
    if (!Array.isArray(counts)) throw new PermanentJobError('Event has no inventory_counts')
    return processInventoryUpdates(config.locationId, counts, job.event_id, job.tenant_id)
  }

  throw new PermanentJobError(`Unsupported event type ${job.event_type}`)
}

/** Record a processed event in webhook_events, which catalog sync reads its start time from. */
async function recordWebhookEvent(supabase: ServiceClient, job: SquareWebhookJob, result: unknown, startedAt: string) {
  const { error } = await supabase.from('webhook_events').upsert(
    {
      tenant_id: job.tenant_id,
      event_id: job.event_id,
      event_type: job.event_type,
      merchant_id: (job.payload?.merchant_id as string | undefined) ?? null,
      event_data: job.payload,
      sync_result: result,
      // The sync's start time, so the next catalog sync also picks up changes
      // made while this one was running.
      processed_at: startedAt,
    },
    { onConflict: 'tenant_id,event_id', ignoreDuplicates: true },
  )
  if (error) console.warn(`[square-webhook] could not record webhook event ${job.event_id}: ${error.message}`)
}

async function finishJob(supabase: ServiceClient, job: SquareWebhookJob, result: unknown, startedAt: string) {
  const now = new Date().toISOString()
  await supabase
    .from('square_webhook_jobs')
    .update({ status: 'done', result, last_error: null, locked_at: null, completed_at: now, updated_at: now })
    .eq('id', job.id)
    .eq('tenant_id', job.tenant_id)

  // A catalog event only means "something changed", and the sync just read
  // everything changed since the last sync. Catalog events received before
  // this sync began are covered by it.
  if (job.event_type === CATALOG_EVENT) {
    const { data: covered } = await supabase
      .from('square_webhook_jobs')
      .update({
        status: 'done',
        result: { covered_by_job: job.id },
        completed_at: now,
        updated_at: now,
      })
      .eq('tenant_id', job.tenant_id)
      .eq('event_type', CATALOG_EVENT)
      .eq('status', 'pending')
      .lte('received_at', startedAt)
      .select('id')
    if (covered?.length) logJob('covered', job, { covered_jobs: covered.length })
  }
}

async function failJob(supabase: ServiceClient, job: SquareWebhookJob, error: unknown) {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000)
  const permanent = error instanceof PermanentJobError
  const dead = permanent || job.attempts >= job.max_attempts
  const now = new Date()
  const nextAttemptAt = new Date(now.getTime() + retryDelayMinutes(job.attempts) * 60_000)

  await supabase
    .from('square_webhook_jobs')
    .update({
      status: dead ? 'dead' : 'pending',
      last_error: message,
      locked_at: null,
      next_attempt_at: dead ? now.toISOString() : nextAttemptAt.toISOString(),
      completed_at: dead ? now.toISOString() : null,
      updated_at: now.toISOString(),
    })
    .eq('id', job.id)
    .eq('tenant_id', job.tenant_id)

  if (dead) {
    console.error(
      JSON.stringify({
        source: 'square-webhook',
        actor: 'square-webhook-worker',
        action: 'dead',
        tenant_id: job.tenant_id,
        job_id: job.id,
        event_id: job.event_id,
        event_type: job.event_type,
        attempts: job.attempts,
        permanent,
        error: message,
      }),
    )
  } else {
    logJob('retry_scheduled', job, { attempts: job.attempts, next_attempt_at: nextAttemptAt.toISOString(), error: message })
  }
}

export interface ProcessSummary {
  claimed: number
  done: number
  retried: number
  dead: number
}

/**
 * Claim and run due jobs until none are left or the deadline passes. Jobs
 * for one tenant run one at a time, oldest first; different tenants don't
 * wait for each other.
 */
export async function processSquareWebhookJobs(opts: { deadlineMs?: number; tenantId?: string; batchSize?: number } = {}): Promise<ProcessSummary> {
  const supabase = createServiceClient()
  const deadline = Date.now() + (opts.deadlineMs ?? 240_000)
  const summary: ProcessSummary = { claimed: 0, done: 0, retried: 0, dead: 0 }

  while (Date.now() < deadline) {
    const { data, error } = await supabase.rpc('claim_square_webhook_jobs', {
      p_limit: opts.batchSize ?? 5,
      p_tenant_id: opts.tenantId ?? null,
    })
    if (error) throw new Error(`Failed to claim Square webhook jobs: ${error.message}`)
    const jobs = (data ?? []) as SquareWebhookJob[]
    if (jobs.length === 0) break
    summary.claimed += jobs.length

    // Claimed jobs belong to different tenants, so they can run side by side.
    await Promise.all(
      jobs.map(async (job) => {
        const startedAt = new Date().toISOString()
        const t0 = Date.now()
        logJob('started', job, { attempt: job.attempts })
        try {
          const result = await runJob(job)
          await recordWebhookEvent(supabase, job, result, startedAt)
          await finishJob(supabase, job, result, startedAt)
          logJob('done', job, { attempt: job.attempts, duration_ms: Date.now() - t0 })
          summary.done++
        } catch (err) {
          await failJob(supabase, job, err)
          if (err instanceof PermanentJobError || job.attempts >= job.max_attempts) summary.dead++
          else summary.retried++
        }
      }),
    )
  }

  return summary
}
