/** Progress helpers for the estimate batch panel (MOK-181), free of React for unit tests. */
export type BatchStatus = {
  id: string
  status: 'running' | 'done' | 'cancelled'
  total: number
  counts: Record<'queued' | 'running' | 'done' | 'skipped' | 'failed', number>
  estimated_cost_usd: number | null
  created_at: string
  last_activity_at: string | null
  finished_at: string | null
}

export function batchProgress(b: Pick<BatchStatus, 'total' | 'counts'>) {
  const finished = b.counts.done + b.counts.skipped + b.counts.failed
  return { finished, pct: b.total > 0 ? Math.round((finished / b.total) * 100) : 0 }
}

/** A running batch with no item started or finished for 3 minutes has probably stopped. */
export const STALL_MS = 3 * 60_000

export function isStalled(b: Pick<BatchStatus, 'status' | 'created_at' | 'last_activity_at'>, nowMs: number): boolean {
  if (b.status !== 'running') return false
  const last = new Date(b.last_activity_at ?? b.created_at).getTime()
  return nowMs - last > STALL_MS
}
