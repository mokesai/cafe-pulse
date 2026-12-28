'use client'

/**
 * Estimate many products in the background (MOK-181): preview the next batch (count and cost),
 * start it, watch progress, and resume it if it stopped partway.
 */
import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { batchProgress, isStalled, type BatchStatus } from './estimate-batch-progress'

type Preview = {
  product_ids: string[]
  product_names: string[]
  missing_total: number
  used_last_24h: number
  daily_limit: number
  estimated_cost_usd: number
}

const BATCH_KEY = ['cogs', 'ai-recipe-batch']

async function jsonOrThrow(res: Response) {
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`)
  return body
}

export default function EstimateBatchPanel({ missingCount, onProgress }: { missingCount: number; onProgress: () => void }) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState<string | null>(null)

  const { data, refetch } = useQuery<{ batch: BatchStatus | null }>({
    queryKey: BATCH_KEY,
    queryFn: async () => jsonOrThrow(await fetch('/api/admin/cogs/recipes/batches')),
    refetchInterval: q => (q.state.data?.batch?.status === 'running' ? 3000 : false),
  })
  const batch = data?.batch ?? null
  const running = batch?.status === 'running'
  const progress = batch ? batchProgress(batch) : null

  // Refresh the queue and coverage as estimates land.
  const lastFinished = useRef<number | null>(null)
  useEffect(() => {
    if (!progress) return
    if (lastFinished.current !== null && progress.finished !== lastFinished.current) onProgress()
    lastFinished.current = progress.finished
  }, [progress, onProgress])

  const previewMutation = useMutation({
    mutationFn: async () =>
      jsonOrThrow(
        await fetch('/api/admin/cogs/recipes/batches', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dry_run: true }),
        }),
      ),
    onSuccess: (body: { preview: Preview }) => {
      setError(null)
      setPreview(body.preview)
    },
    onError: (e: Error) => setError(e.message),
  })

  const start = useMutation({
    mutationFn: async () =>
      jsonOrThrow(
        await fetch('/api/admin/cogs/recipes/batches', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit: preview?.product_ids.length }),
        }),
      ),
    onSuccess: () => {
      setPreview(null)
      setError(null)
      refetch()
    },
    onError: (e: Error) => setError(e.message),
  })

  const resume = useMutation({
    mutationFn: async (id: string) =>
      jsonOrThrow(await fetch(`/api/admin/cogs/recipes/batches/${id}/resume`, { method: 'POST' })),
    onSuccess: () => refetch(),
    onError: (e: Error) => setError(e.message),
  })

  return (
    <div className="rounded-md border border-primary-100 bg-primary-50/40 p-4" data-testid="estimate-batch-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-gray-900">Estimate in the background</div>
          <p className="text-xs text-gray-600">
            Up to 25 of the busiest missing products per batch, one at a time. You can leave this page; estimates land in the
            review queue as they finish.
          </p>
        </div>
        {!running && (
          <button
            type="button"
            disabled={missingCount === 0 || previewMutation.isPending}
            onClick={() => previewMutation.mutate()}
            className="rounded-md bg-primary-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-primary-700 disabled:opacity-50"
          >
            {previewMutation.isPending ? 'Checking…' : 'Estimate next batch…'}
          </button>
        )}
      </div>

      {preview && !running && (
        <div className="mt-3 rounded border border-gray-200 bg-white p-3 text-sm">
          <p className="text-gray-900">
            Estimate <strong>{preview.product_ids.length}</strong> of {preview.missing_total} missing products for about{' '}
            <strong>${preview.estimated_cost_usd.toFixed(2)}</strong>.
          </p>
          <p className="mt-1 text-xs text-gray-500">
            {preview.used_last_24h} of {preview.daily_limit} estimates used in the last 24 hours. First up:{' '}
            {preview.product_names.slice(0, 5).join(', ')}
            {preview.product_names.length > 5 ? '…' : ''}
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={start.isPending}
              onClick={() => start.mutate()}
              className="rounded-md bg-primary-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-primary-700 disabled:opacity-50"
            >
              {start.isPending ? 'Starting…' : 'Start batch'}
            </button>
            <button
              type="button"
              onClick={() => setPreview(null)}
              className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {batch && progress && (
        <div className="mt-3 text-sm">
          <div className="flex justify-between text-xs text-gray-600">
            <span>
              {running ? 'Running' : 'Last batch'}: {progress.finished} of {batch.total} ·{' '}
              {batch.counts.done} estimated · {batch.counts.skipped} skipped · {batch.counts.failed} failed
            </span>
            {batch.estimated_cost_usd !== null && <span>~${batch.estimated_cost_usd.toFixed(2)}</span>}
          </div>
          <div className="mt-1 h-2 w-full overflow-hidden rounded bg-gray-200" role="progressbar" aria-valuenow={progress.pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full bg-primary-600 transition-all" style={{ width: `${progress.pct}%` }} />
          </div>
          {running && isStalled(batch, Date.now()) && (
            <div className="mt-2 flex items-center gap-2 text-xs text-amber-800">
              No progress for a few minutes; the run may have stopped.
              <button
                type="button"
                disabled={resume.isPending}
                onClick={() => resume.mutate(batch.id)}
                className="rounded border border-amber-300 bg-white px-2 py-0.5 text-amber-900 hover:bg-amber-50 disabled:opacity-50"
              >
                Resume
              </button>
            </div>
          )}
        </div>
      )}

      {error && <div role="alert" className="mt-2 text-sm text-red-700">{error}</div>}
    </div>
  )
}
