/**
 * Background batches of AI recipe estimates (MOK-181).
 *
 * createEstimateBatch() queues the busiest products that are missing a recipe (up to 25) and
 * returns a cost estimate; processEstimateBatch() works through the queue one product at a time
 * until it runs out of items or time. Each item goes through estimateProducts(), which checks
 * again for a recipe or pending estimate just before the AI call, so a resumed batch never pays
 * twice for a product. Limits: 25 per batch, one running batch per tenant, 100 estimates per
 * tenant per rolling 24 hours.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { estimateProducts, loadIngredientCandidates } from '@/lib/cogs/estimate-products'
import { loadRecipeCoverage } from '@/lib/cogs/recipe-coverage'
import type { InventoryItemCandidate } from '@/lib/cogs/ai-recipe-service'
import { coreCandidateCount, InsufficientInventoryError, MAX_PROMPT_CANDIDATES, MIN_RECIPE_CANDIDATES } from '@/lib/cogs/draft-inputs'

export const MAX_BATCH_SIZE = 25
export const DAILY_ESTIMATE_LIMIT = 100

/**
 * Rough per-product cost of one estimate. The prompt carries the whole ingredient list, so it
 * grows with inventory. Prices are gpt-4o list prices per million tokens (input / output) and
 * are an estimate for the preview, not a bill.
 */
const PRICE_PER_M_INPUT = 2.5
const PRICE_PER_M_OUTPUT = 10
const PROMPT_BASE_TOKENS = 900
const TOKENS_PER_CANDIDATE = 40
const OUTPUT_TOKENS = 500

export function estimateCostPerProduct(candidateCount: number): number {
  const inputTokens = PROMPT_BASE_TOKENS + TOKENS_PER_CANDIDATE * candidateCount
  return (inputTokens * PRICE_PER_M_INPUT + OUTPUT_TOKENS * PRICE_PER_M_OUTPUT) / 1_000_000
}

/** How many products a new batch may take: the request, the batch cap and today's allowance. */
export function batchSize(requested: number | undefined, usedLast24h: number, available: number): number {
  const want = Math.max(1, Math.min(requested ?? MAX_BATCH_SIZE, MAX_BATCH_SIZE))
  const allowance = Math.max(0, DAILY_ESTIMATE_LIMIT - usedLast24h)
  return Math.min(want, allowance, available)
}

async function estimatesInLast24h(supabase: SupabaseClient, tenantId: string): Promise<number> {
  const since = new Date(Date.now() - 86_400_000).toISOString()
  const { count, error } = await supabase
    .from('ai_recipe_estimates')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', tenantId)
    .gte('generated_at', since)
  if (error) throw new Error(error.message)
  return count ?? 0
}

export type BatchPreview = {
  product_ids: string[]
  product_names: string[]
  missing_total: number
  used_last_24h: number
  daily_limit: number
  estimated_cost_usd: number
}

export type CreateBatchResult =
  | { ok: true; dryRun: true; preview: BatchPreview }
  | { ok: true; dryRun: false; preview: BatchPreview; batchId: string }
  | { ok: false; status: 409 | 429 | 422; error: string; preview?: BatchPreview; batchId?: string }

export async function createEstimateBatch(
  supabase: SupabaseClient,
  tenantId: string,
  opts: { actorId: string | null; limit?: number; dryRun?: boolean },
): Promise<CreateBatchResult> {
  const { data: running, error: runningError } = await supabase
    .from('ai_recipe_estimate_batches')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('status', 'running')
    .maybeSingle()
  if (runningError) throw new Error(runningError.message)

  const [coverage, used, candidates] = await Promise.all([
    loadRecipeCoverage(supabase, tenantId),
    estimatesInLast24h(supabase, tenantId),
    loadIngredientCandidates(supabase, tenantId),
  ])
  const missing = coverage.products.filter(p => p.status === 'missing') // already busiest first
  const size = batchSize(opts.limit, used, missing.length)
  const chosen = missing.slice(0, size)
  const preview: BatchPreview = {
    product_ids: chosen.map(p => p.id),
    product_names: chosen.map(p => p.name),
    missing_total: missing.length,
    used_last_24h: used,
    daily_limit: DAILY_ESTIMATE_LIMIT,
    estimated_cost_usd: Math.round(estimateCostPerProduct(Math.min(candidates.length, MAX_PROMPT_CANDIDATES)) * chosen.length * 100) / 100,
  }

  if (running) return { ok: false, status: 409, error: 'A batch is already running.', preview, batchId: running.id }
  if (missing.length === 0) return { ok: false, status: 422, error: 'No products are missing a recipe.', preview }
  const have = coreCandidateCount(candidates)
  if (have < MIN_RECIPE_CANDIDATES) {
    return { ok: false, status: 422, error: new InsufficientInventoryError(have).message, preview }
  }
  if (size === 0) {
    return { ok: false, status: 429, error: `Daily limit of ${DAILY_ESTIMATE_LIMIT} estimates reached. Try again tomorrow.`, preview }
  }
  if (opts.dryRun) return { ok: true, dryRun: true, preview }

  const { data: batch, error: batchError } = await supabase
    .from('ai_recipe_estimate_batches')
    .insert({
      tenant_id: tenantId,
      requested_by: opts.actorId,
      total: chosen.length,
      estimated_cost_usd: preview.estimated_cost_usd,
    })
    .select('id')
    .single()
  if (batchError || !batch) {
    if ((batchError as { code?: string } | null)?.code === '23505') {
      return { ok: false, status: 409, error: 'A batch is already running.', preview }
    }
    throw new Error(batchError?.message ?? 'Failed to create batch')
  }

  const { error: itemsError } = await supabase.from('ai_recipe_estimate_batch_items').insert(
    chosen.map((p, i) => ({ tenant_id: tenantId, batch_id: batch.id, product_id: p.id, position: i })),
  )
  if (itemsError) {
    await supabase.from('ai_recipe_estimate_batches').delete().eq('id', batch.id).eq('tenant_id', tenantId)
    throw new Error(itemsError.message)
  }

  console.info(JSON.stringify({
    tag: 'audit',
    action: 'cogs.ai_recipe.batch_start',
    tenant_id: tenantId,
    actor_id: opts.actorId,
    batch_id: batch.id,
    product_count: chosen.length,
    estimated_cost_usd: preview.estimated_cost_usd,
  }))

  return { ok: true, dryRun: false, preview, batchId: batch.id }
}

export type ProcessBatchResult = { processed: number; done: number; skipped: number; failed: number; finished: boolean }

/** Work through a batch until it is empty or `deadlineMs` passes. Safe to run again (Resume). */
export async function processEstimateBatch(
  supabase: SupabaseClient,
  tenantId: string,
  batchId: string,
  opts: { deadlineMs?: number; actorId?: string | null } = {},
): Promise<ProcessBatchResult> {
  const out: ProcessBatchResult = { processed: 0, done: 0, skipped: 0, failed: 0, finished: false }
  let candidates: InventoryItemCandidate[] | null = null

  while (!opts.deadlineMs || Date.now() < opts.deadlineMs) {
    const { data: claimed, error: claimError } = await supabase.rpc('claim_ai_recipe_batch_item', {
      p_tenant_id: tenantId,
      p_batch_id: batchId,
    })
    if (claimError) throw new Error(claimError.message)
    const item = (claimed as Array<{ id: string; product_id: string }> | null)?.[0]
    if (!item) break

    out.processed += 1
    const finish = async (patch: Record<string, unknown>) => {
      const { error } = await supabase
        .from('ai_recipe_estimate_batch_items')
        .update({ ...patch, finished_at: new Date().toISOString() })
        .eq('id', item.id)
        .eq('tenant_id', tenantId)
      if (error) throw new Error(error.message)
    }

    try {
      candidates ??= await loadIngredientCandidates(supabase, tenantId)
      const result = await estimateProducts(supabase, tenantId, [item.product_id], {
        actorId: opts.actorId ?? null,
        candidates,
      })
      if (result.estimates[0]) {
        out.done += 1
        await finish({ status: 'done', estimate_id: result.estimates[0].id, error: null })
      } else if (result.skipped[0]) {
        out.skipped += 1
        await finish({ status: 'skipped', skip_reason: result.skipped[0].reason })
      } else {
        out.failed += 1
        await finish({ status: 'failed', error: 'AI call failed' })
      }
    } catch (err) {
      out.failed += 1
      await finish({ status: 'failed', error: err instanceof Error ? err.message.slice(0, 500) : 'Unknown error' })
    }
  }

  out.finished = await finishBatchIfComplete(supabase, tenantId, batchId)
  return out
}

/** Mark the batch done when nothing is left to claim. Items stuck after two tries are failed. */
async function finishBatchIfComplete(supabase: SupabaseClient, tenantId: string, batchId: string): Promise<boolean> {
  const stale = new Date(Date.now() - 10 * 60_000).toISOString()
  await supabase
    .from('ai_recipe_estimate_batch_items')
    .update({ status: 'failed', error: 'Timed out twice', finished_at: new Date().toISOString() })
    .eq('tenant_id', tenantId)
    .eq('batch_id', batchId)
    .eq('status', 'running')
    .gte('attempts', 2)
    .lt('started_at', stale)

  const { count, error } = await supabase
    .from('ai_recipe_estimate_batch_items')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', tenantId)
    .eq('batch_id', batchId)
    .in('status', ['queued', 'running'])
  if (error) throw new Error(error.message)
  if ((count ?? 0) > 0) return false

  const { error: updateError } = await supabase
    .from('ai_recipe_estimate_batches')
    .update({ status: 'done', finished_at: new Date().toISOString() })
    .eq('tenant_id', tenantId)
    .eq('id', batchId)
    .eq('status', 'running')
  if (updateError) throw new Error(updateError.message)
  return true
}

export type BatchStatus = {
  id: string
  status: 'running' | 'done' | 'cancelled'
  total: number
  counts: Record<'queued' | 'running' | 'done' | 'skipped' | 'failed', number>
  estimated_cost_usd: number | null
  created_at: string
  updated_at: string
  last_activity_at: string | null
  finished_at: string | null
}

/** The tenant's latest batch with item counts, or null. */
export async function latestBatchStatus(supabase: SupabaseClient, tenantId: string): Promise<BatchStatus | null> {
  const { data: batch, error } = await supabase
    .from('ai_recipe_estimate_batches')
    .select('id, status, total, estimated_cost_usd, created_at, updated_at, finished_at')
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!batch) return null

  const { data: items, error: itemsError } = await supabase
    .from('ai_recipe_estimate_batch_items')
    .select('status, started_at, finished_at')
    .eq('tenant_id', tenantId)
    .eq('batch_id', batch.id)
  if (itemsError) throw new Error(itemsError.message)

  const counts = { queued: 0, running: 0, done: 0, skipped: 0, failed: 0 }
  let last: string | null = null
  for (const i of items ?? []) {
    counts[i.status as keyof typeof counts] += 1
    for (const t of [i.started_at, i.finished_at]) if (t && (!last || t > last)) last = t
  }
  return {
    id: batch.id,
    status: batch.status,
    total: batch.total,
    counts,
    estimated_cost_usd: batch.estimated_cost_usd !== null ? Number(batch.estimated_cost_usd) : null,
    created_at: batch.created_at,
    updated_at: batch.updated_at,
    last_activity_at: last,
    finished_at: batch.finished_at,
  }
}
