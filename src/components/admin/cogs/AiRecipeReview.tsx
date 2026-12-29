'use client'

/**
 * AI recipes: coverage, products missing a recipe, and the review queue for AI estimates
 * (MOK-180). Generate per product or for up to 10 at once; review each line's confidence,
 * edit quantity / unit / loss %, remove lines, then approve or reject.
 */
import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RefreshCw, Sparkles } from 'lucide-react'
import EstimateBatchPanel from './EstimateBatchPanel'
import { approvalPayload, draftFromEstimate, isEdited, type DraftLine, type EstimateLine } from './ai-recipe-draft'
import { describeOp, type VariationOp } from '@/lib/cogs/variation-changes'

const RECIPE_UNITS = ['each', 'g', 'oz', 'lb', 'ml', 'liter', 'gallon'] as const
const MAX_BATCH = 10
/** Below this overall confidence a draft gets a "check every line" badge (MOK-262). */
const LOW_CONFIDENCE = 0.4

type ProductRow = {
  id: string
  name: string
  category: string | null
  status: 'recipe' | 'pending' | 'stocked' | 'missing'
  estimate_id: string | null
  sold_90d: number
}

type Estimate = {
  id: string
  product_id: string | null
  product_name: string
  estimated_ingredients: EstimateLine[]
  ai_confidence: number | null
  ai_reasoning: string | null
  generated_at: string
  /** Inventory changed after this draft was made (MOK-262). */
  stale?: boolean
  /** The AI found no ingredients (MOK-262). */
  empty?: boolean
  /** MOK-261: the variation the base recipe describes, and each other variation's changes. */
  base_variation_name?: string | null
  variation_notes?: string[]
  variations?: Array<{ sellable_id: string; name: string; ops: VariationOp[]; has_manual_override: boolean }>
}

type Ingredient = {
  id: string
  item_name: string
  unit_type: string
  unit_cost: number
  content_qty: number | null
  content_unit: string | null
}

export type RecipeReviewData = {
  products: ProductRow[]
  coverage: {
    products_needing_recipe: number
    products_with_recipe: number
    products_pct: number | null
    units_sold_90d_needing_recipe: number
    units_sold_90d_with_recipe: number
    units_sold_pct: number | null
    stocked_products: number
  }
  estimates: Estimate[]
  ingredients: Ingredient[]
  min_inventory?: { have: number; need: number }
}

const QUERY_KEY = ['cogs', 'ai-recipes']

async function jsonOrThrow(res: Response) {
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const details = Array.isArray(body.details) ? `\n• ${body.details.join('\n• ')}` : ''
    throw new Error(`${body.error ?? `Request failed (${res.status})`}${details}`)
  }
  return body
}

function confidenceClass(c: number | undefined) {
  if (c === undefined || c === null) return 'bg-gray-100 text-gray-700'
  if (c >= 0.8) return 'bg-green-100 text-green-800'
  if (c >= 0.5) return 'bg-amber-100 text-amber-800'
  return 'bg-red-100 text-red-800'
}

const pctText = (p: number | null) => (p === null ? '—' : `${p}%`)

export default function AiRecipeReview() {
  const queryClient = useQueryClient()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [showAll, setShowAll] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const { data, isLoading, error, refetch, isFetching } = useQuery<RecipeReviewData>({
    queryKey: QUERY_KEY,
    queryFn: async () => jsonOrThrow(await fetch('/api/admin/cogs/recipes')),
  })

  const refresh = () => queryClient.invalidateQueries({ queryKey: QUERY_KEY })

  const generate = useMutation({
    mutationFn: async (args: string[] | { ids: string[]; force: boolean }) => {
      const { ids, force } = Array.isArray(args) ? { ids: args, force: false } : args
      return jsonOrThrow(
        await fetch('/api/admin/cogs/recipes/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ product_ids: ids, force }),
        }),
      )
    },
    onSuccess: (body: { generated_count: number; skipped?: unknown[] }) => {
      setSelected(new Set())
      const skipped = body.skipped?.length ? ` ${body.skipped.length} already had a recipe.` : ''
      setMessage({ kind: 'ok', text: `Generated ${body.generated_count} estimate(s) for review.${skipped}` })
      refresh()
    },
    onError: (e: Error) => setMessage({ kind: 'error', text: e.message }),
  })

  const missing = useMemo(() => (data?.products ?? []).filter(p => p.status === 'missing'), [data])
  const visibleMissing = showAll ? missing : missing.slice(0, 15)

  const toggle = (id: string) =>
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else if (next.size < MAX_BATCH) next.add(id)
      return next
    })

  if (isLoading) return <div className="rounded-lg border border-gray-200 bg-white p-6 text-sm text-gray-600">Loading AI recipes…</div>
  if (error) return <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-sm text-red-800">{(error as Error).message}</div>
  if (!data) return null

  const c = data.coverage
  const staleIds = data.estimates.filter(e => (e.stale || e.empty) && e.product_id).map(e => e.product_id as string)
  const lowInventory = !!data.min_inventory && data.min_inventory.have < data.min_inventory.need

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm space-y-6" data-testid="ai-recipe-review">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
            <Sparkles className="h-5 w-5 text-primary-600" /> AI Recipes
          </h2>
          <p className="mt-1 text-sm text-gray-600">
            Prepared items need an approved recipe before their sales deduct ingredients. Items sold as stocked goods
            ({c.stocked_products}) deduct directly and don&rsquo;t need one.
          </p>
        </div>
        <button
          type="button"
          onClick={() => refetch()}
          className="inline-flex items-center gap-1 rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
        >
          <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-md bg-gray-50 p-4">
          <div className="text-xs uppercase text-gray-500">Products with a recipe</div>
          <div className="text-2xl font-semibold text-gray-900" data-testid="coverage-products">{pctText(c.products_pct)}</div>
          <div className="text-xs text-gray-500">{c.products_with_recipe} of {c.products_needing_recipe}</div>
        </div>
        <div className="rounded-md bg-gray-50 p-4">
          <div className="text-xs uppercase text-gray-500">Units sold covered (90 days)</div>
          <div className="text-2xl font-semibold text-gray-900">{pctText(c.units_sold_pct)}</div>
          <div className="text-xs text-gray-500">
            {Math.round(c.units_sold_90d_with_recipe)} of {Math.round(c.units_sold_90d_needing_recipe)}
          </div>
        </div>
        <div className="rounded-md bg-gray-50 p-4">
          <div className="text-xs uppercase text-gray-500">Waiting for review</div>
          <div className="text-2xl font-semibold text-gray-900">{data.estimates.length}</div>
          <div className="text-xs text-gray-500">AI estimates</div>
        </div>
      </div>

      {message && (
        <div
          role="status"
          className={`whitespace-pre-line rounded-md p-3 text-sm ${message.kind === 'ok' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-800'}`}
        >
          {message.text}
        </div>
      )}

      <EstimateBatchPanel missingCount={missing.length} onProgress={refresh} />

      <section>
        <div className="mb-2 flex items-center justify-between gap-4">
          <h3 className="text-sm font-semibold text-gray-900">Missing a recipe ({missing.length})</h3>
          <button
            type="button"
            disabled={selected.size === 0 || generate.isPending}
            onClick={() => generate.mutate([...selected])}
            className="rounded-md bg-primary-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-primary-700 disabled:opacity-50"
          >
            {generate.isPending ? 'Generating…' : `Generate for ${selected.size} selected`}
          </button>
        </div>
        <p className="mb-2 text-xs text-gray-500">
          Busiest first. Select up to {MAX_BATCH}; each is one AI call (a few seconds, about a cent).
        </p>
        {missing.length === 0 ? (
          <p className="text-sm text-gray-600">Every prepared product has a recipe or an estimate waiting.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500">
                <tr>
                  <th className="px-3 py-2" />
                  <th className="px-3 py-2">Product</th>
                  <th className="px-3 py-2">Category</th>
                  <th className="px-3 py-2 text-right">Sold (90d)</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {visibleMissing.map(p => (
                  <tr key={p.id}>
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        aria-label={`Select ${p.name}`}
                        checked={selected.has(p.id)}
                        disabled={!selected.has(p.id) && selected.size >= MAX_BATCH}
                        onChange={() => toggle(p.id)}
                      />
                    </td>
                    <td className="px-3 py-2 text-gray-900">{p.name}</td>
                    <td className="px-3 py-2 text-gray-600">{p.category ?? '—'}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{Math.round(p.sold_90d)}</td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        disabled={generate.isPending}
                        onClick={() => generate.mutate([p.id])}
                        className="text-primary-700 hover:underline disabled:opacity-50"
                      >
                        Generate
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {missing.length > 15 && (
              <button type="button" onClick={() => setShowAll(v => !v)} className="mt-2 text-sm text-primary-700 hover:underline">
                {showAll ? 'Show fewer' : `Show all ${missing.length}`}
              </button>
            )}
          </div>
        )}
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-gray-900">Review queue ({data.estimates.length})</h3>
          {staleIds.length > 0 && (
            <button
              type="button"
              disabled={generate.isPending}
              onClick={() => generate.mutate({ ids: staleIds.slice(0, MAX_BATCH), force: true })}
              className="rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm text-amber-900 hover:bg-amber-100 disabled:opacity-50"
              data-testid="regenerate-stale"
            >
              Regenerate out-of-date drafts ({Math.min(staleIds.length, MAX_BATCH)}
              {staleIds.length > MAX_BATCH ? ` of ${staleIds.length}` : ''})
            </button>
          )}
        </div>
        {lowInventory && (
          <p role="alert" className="rounded bg-amber-50 p-2 text-sm text-amber-900" data-testid="low-inventory">
            Only {data.min_inventory!.have} ingredient or supply items in inventory. Add at least {data.min_inventory!.need} before
            generating recipes, or the AI has nothing to build them from.
          </p>
        )}
        {data.estimates.length === 0 && <p className="text-sm text-gray-600">No estimates waiting.</p>}
        {data.estimates.map(e => (
          <EstimateCard
            key={`${e.id}-${e.generated_at}`}
            estimate={e}
            ingredients={data.ingredients}
            regenerating={generate.isPending}
            onRegenerate={() => e.product_id && generate.mutate({ ids: [e.product_id], force: true })}
            onDone={text => {
              setMessage({ kind: 'ok', text })
              refresh()
            }}
          />
        ))}
      </section>
    </div>
  )
}

function EstimateCard({
  estimate,
  ingredients,
  regenerating,
  onRegenerate,
  onDone,
}: {
  estimate: Estimate
  ingredients: Ingredient[]
  regenerating: boolean
  onRegenerate: () => void
  onDone: (text: string) => void
}) {
  const initial: DraftLine[] = useMemo(() => draftFromEstimate(estimate.estimated_ingredients), [estimate])
  const [lines, setLines] = useState<DraftLine[]>(initial)
  const [error, setError] = useState<string | null>(null)
  const byId = useMemo(() => new Map(ingredients.map(i => [i.id, i])), [ingredients])
  const initialVariations = useMemo(() => estimate.variations ?? [], [estimate])
  const [variations, setVariations] = useState(initialVariations)
  const [replaceManual, setReplaceManual] = useState<Set<string>>(new Set())
  const variationsEdited = variations.some((v, i) => v.ops.length !== initialVariations[i]?.ops.length) || replaceManual.size > 0
  const nameOf = (id: string | null) => (id ? byId.get(id)?.item_name ?? 'item' : 'item')
  const removeOp = (vi: number, oi: number) =>
    setVariations(prev => prev.map((v, i) => (i === vi ? { ...v, ops: v.ops.filter((_, j) => j !== oi) } : v)))
  const edited = isEdited(lines, initial)

  const update = (idx: number, patch: Partial<DraftLine>) =>
    setLines(prev => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)))

  const approve = useMutation({
    mutationFn: async () =>
      jsonOrThrow(
        await fetch(`/api/admin/cogs/recipes/${estimate.id}/approve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...approvalPayload(lines),
            ...(initialVariations.length
              ? { variations: variations.map(v => ({ sellable_id: v.sellable_id, ops: v.ops, replace_manual: replaceManual.has(v.sellable_id) })) }
              : {}),
          }),
        }),
      ),
    onSuccess: () => onDone(`Approved the recipe for ${estimate.product_name}.`),
    onError: (e: Error) => setError(e.message),
  })

  const reject = useMutation({
    mutationFn: async () =>
      jsonOrThrow(
        await fetch(`/api/admin/cogs/recipes/${estimate.id}/reject`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }),
      ),
    onSuccess: () => onDone(`Rejected the estimate for ${estimate.product_name}.`),
    onError: (e: Error) => setError(e.message),
  })

  const busy = approve.isPending || reject.isPending
  const lineCost = (l: DraftLine) => {
    const item = byId.get(l.inventory_item_id)
    return item ? item.unit_cost : null
  }

  return (
    <div className="rounded-md border border-gray-200 p-4" data-testid={`estimate-${estimate.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="font-medium text-gray-900">{estimate.product_name}</div>
          {estimate.ai_reasoning && <p className="mt-1 max-w-3xl text-xs text-gray-600">{estimate.ai_reasoning}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!estimate.empty && estimate.ai_confidence !== null && estimate.ai_confidence < LOW_CONFIDENCE && (
            <span className="rounded bg-red-50 px-2 py-0.5 text-xs font-medium text-red-800" data-testid="low-confidence">
              Low confidence: check every line
            </span>
          )}
          <span className={`rounded px-2 py-0.5 text-xs font-medium ${confidenceClass(estimate.ai_confidence ?? undefined)}`}>
            Overall {estimate.ai_confidence !== null ? `${Math.round(estimate.ai_confidence * 100)}%` : '—'}
          </span>
        </div>
      </div>

      {(estimate.empty || estimate.stale) && (
        <div
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded bg-amber-50 p-2 text-sm text-amber-900"
          data-testid={estimate.empty ? 'draft-empty' : 'draft-stale'}
        >
          <span>
            {estimate.empty
              ? 'No ingredients found. Approve stays off until lines are added; regenerating may do better now.'
              : 'Inventory changed since this draft was made. Regenerate to use the current items.'}
          </span>
          <button
            type="button"
            disabled={regenerating || !estimate.product_id}
            onClick={onRegenerate}
            className="rounded-md border border-amber-300 bg-white px-2 py-1 text-xs font-medium hover:bg-amber-100 disabled:opacity-50"
          >
            {regenerating ? 'Regenerating…' : 'Regenerate'}
          </button>
        </div>
      )}

      <table className="mt-3 min-w-full text-sm">
        <thead className="text-left text-xs uppercase text-gray-500">
          <tr>
            <th className="py-1 pr-2">Ingredient</th>
            <th className="py-1 pr-2">Qty</th>
            <th className="py-1 pr-2">Unit</th>
            <th className="py-1 pr-2">Loss %</th>
            <th className="py-1 pr-2">Confidence</th>
            <th className="py-1" />
          </tr>
        </thead>
        <tbody>
          {lines.map((l, idx) => {
            const item = byId.get(l.inventory_item_id)
            const unitOk = (RECIPE_UNITS as readonly string[]).includes(l.unit)
            return (
              <tr key={idx} className="align-top">
                <td className="py-1 pr-2">
                  <select
                    aria-label="Ingredient"
                    value={l.inventory_item_id}
                    onChange={e => update(idx, { inventory_item_id: e.target.value })}
                    className="w-64 rounded border border-gray-300 px-2 py-1"
                  >
                    {!item && <option value={l.inventory_item_id}>(not in inventory)</option>}
                    {ingredients.map(i => (
                      <option key={i.id} value={i.id}>{i.item_name}</option>
                    ))}
                  </select>
                  {item && (
                    <div className="mt-0.5 text-xs text-gray-500">
                      Stocked in {item.unit_type}
                      {item.content_qty && item.content_unit ? ` (${item.content_qty} ${item.content_unit} each)` : ''}
                      {lineCost(l) !== null ? ` · $${lineCost(l)!.toFixed(2)}/${item.unit_type}` : ''}
                    </div>
                  )}
                  {l.notes && <div className="mt-0.5 text-xs italic text-gray-400">{l.notes}</div>}
                </td>
                <td className="py-1 pr-2">
                  <input
                    aria-label="Quantity"
                    type="number"
                    min="0"
                    step="any"
                    value={l.qty}
                    onChange={e => update(idx, { qty: e.target.value })}
                    className="w-20 rounded border border-gray-300 px-2 py-1"
                  />
                </td>
                <td className="py-1 pr-2">
                  <select
                    aria-label="Unit"
                    value={l.unit}
                    onChange={e => update(idx, { unit: e.target.value })}
                    className={`rounded border px-2 py-1 ${unitOk ? 'border-gray-300' : 'border-red-400 bg-red-50'}`}
                  >
                    {!unitOk && <option value={l.unit}>{l.unit} (not supported)</option>}
                    {RECIPE_UNITS.map(u => (
                      <option key={u} value={u}>{u}</option>
                    ))}
                  </select>
                </td>
                <td className="py-1 pr-2">
                  <input
                    aria-label="Loss percent"
                    type="number"
                    min="0"
                    max="100"
                    step="any"
                    value={l.loss_pct}
                    onChange={e => update(idx, { loss_pct: e.target.value })}
                    className="w-16 rounded border border-gray-300 px-2 py-1"
                  />
                </td>
                <td className="py-1 pr-2">
                  <span className={`rounded px-2 py-0.5 text-xs font-medium ${confidenceClass(l.confidence)}`}>
                    {l.confidence !== undefined ? `${Math.round(l.confidence * 100)}%` : 'added'}
                  </span>
                </td>
                <td className="py-1 text-right">
                  <button
                    type="button"
                    onClick={() => setLines(prev => prev.filter((_, i) => i !== idx))}
                    className="text-xs text-red-700 hover:underline"
                  >
                    Remove
                  </button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>

      <button
        type="button"
        onClick={() =>
          setLines(prev => [...prev, { inventory_item_id: ingredients[0]?.id ?? '', qty: '1', unit: 'each', loss_pct: '0' }])
        }
        className="mt-2 text-sm text-primary-700 hover:underline"
      >
        + Add ingredient
      </button>

      {variations.length > 0 && (
        <div className="mt-4 rounded border border-gray-100 bg-gray-50 p-3" data-testid="variation-changes">
          <div className="text-xs font-semibold uppercase text-gray-500">
            Other variations{estimate.base_variation_name ? ` (the recipe above is ${estimate.base_variation_name})` : ''}
          </div>
          <ul className="mt-2 space-y-2 text-sm">
            {variations.map((v, vi) => {
              const kept = v.has_manual_override && !replaceManual.has(v.sellable_id)
              return (
                <li key={v.sellable_id} data-testid={`variation-${v.sellable_id}`}>
                  <span className="font-medium text-gray-900">{v.name}:</span>{' '}
                  {v.ops.length === 0 && (
                    <span className="text-amber-700" data-testid="variation-unchanged">
                      same as the base recipe{estimate.base_variation_name ? ` (${estimate.base_variation_name})` : ''}: check this is right
                    </span>
                  )}
                  {v.ops.map((op, oi) => (
                    <span key={oi} className={`mr-2 inline-flex items-center gap-1 rounded bg-white px-1.5 py-0.5 ${kept ? 'text-gray-400 line-through' : 'text-gray-800'}`}>
                      {describeOp(op, nameOf)}
                      <button type="button" aria-label={`Remove change: ${describeOp(op, nameOf)}`} onClick={() => removeOp(vi, oi)} className="text-gray-400 hover:text-red-600">
                        ×
                      </button>
                    </span>
                  ))}
                  {v.has_manual_override && (
                    <label className="ml-1 inline-flex items-center gap-1 text-xs text-amber-800">
                      <input
                        type="checkbox"
                        checked={replaceManual.has(v.sellable_id)}
                        onChange={e =>
                          setReplaceManual(prev => {
                            const next = new Set(prev)
                            if (e.target.checked) next.add(v.sellable_id)
                            else next.delete(v.sellable_id)
                            return next
                          })
                        }
                      />
                      Has a hand-entered override (kept). Replace it with these changes
                    </label>
                  )}
                </li>
              )
            })}
          </ul>
          {(estimate.variation_notes ?? []).length > 0 && (
            <p className="mt-2 text-xs text-gray-500">Left out: {estimate.variation_notes!.join(' ')}</p>
          )}
        </div>
      )}

      {error && <div role="alert" className="mt-3 whitespace-pre-line rounded bg-red-50 p-2 text-sm text-red-800">{error}</div>}

      <div className="mt-4 flex gap-2">
        <button
          type="button"
          disabled={busy || lines.length === 0}
          onClick={() => {
            setError(null)
            approve.mutate()
          }}
          className="rounded-md bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
        >
          {approve.isPending ? 'Approving…' : edited || variationsEdited ? 'Approve with edits' : 'Approve'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setError(null)
            reject.mutate()
          }}
          className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          Reject
        </button>
      </div>
    </div>
  )
}
