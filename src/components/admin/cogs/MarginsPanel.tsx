'use client'

import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import type { MarginReport, MarginRow, MarginStatus } from '@/lib/cogs/margins'

// MOK-184: margin per menu item = Square menu price − base recipe cost.

type Filter = 'all' | 'above_target' | 'no_price' | 'no_recipe' | 'incomplete_cost'

const STATUS_LABEL: Record<MarginStatus, { label: string; chip: string }> = {
  above_target: { label: 'Above target', chip: 'bg-red-100 text-red-800' },
  incomplete_cost: { label: 'Cost incomplete', chip: 'bg-amber-100 text-amber-800' },
  no_price: { label: 'No price', chip: 'bg-gray-100 text-gray-700' },
  no_recipe: { label: 'No recipe', chip: 'bg-gray-100 text-gray-700' },
  ok: { label: 'On target', chip: 'bg-emerald-100 text-emerald-800' },
}

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'above_target', label: 'Above target' },
  { key: 'incomplete_cost', label: 'Cost incomplete' },
  { key: 'no_price', label: 'No price' },
  { key: 'no_recipe', label: 'No recipe' },
]

const money = (n: number | null) => (n === null ? '—' : `$${n.toFixed(2)}`)
const pct = (n: number | null) => (n === null ? '—' : `${n.toFixed(1)}%`)

async function loadReport(): Promise<MarginReport> {
  const res = await fetch('/api/admin/cogs/margins')
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error || `Request failed (${res.status})`)
  return body.data as MarginReport
}

export default function MarginsPanel({ onOpenRecipes }: { onOpenRecipes?: () => void }) {
  const [filter, setFilter] = useState<Filter>('all')
  const { data, error, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['cogs-margins'],
    queryFn: loadReport,
  })

  const rows = useMemo<MarginRow[]>(
    () => (data?.rows ?? []).filter(r => filter === 'all' || r.status === filter),
    [data, filter],
  )

  return (
    <div className="space-y-4" data-testid="margins-panel">
      <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Menu margins</h2>
            <p className="mt-1 text-sm text-gray-600">
              Square menu price against the base recipe cost. An item is flagged when its cost is more than
              {' '}<strong>{data ? `${data.targetPct}%` : 'the target'}</strong> of its price (your target COGS%).
              Modifier costs such as oat milk or an extra shot are not included. Costs are wholesale: recipe ingredients at their inventory
              cost, or for items sold from stock, the inventory cost of one item. Prices update when you sync the catalog from Square.
            </p>
          </div>
          <button
            type="button"
            onClick={() => refetch()}
            className="inline-flex items-center gap-2 rounded-md bg-white px-3 py-2 text-sm font-semibold text-gray-900 ring-1 ring-gray-200 hover:bg-gray-50"
          >
            <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {data && (
          <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
            {(['above_target', 'ok', 'incomplete_cost', 'no_price', 'no_recipe'] as MarginStatus[]).map(s => (
              <div key={s} className="rounded-md border border-gray-200 px-3 py-2" data-testid={`margins-count-${s}`}>
                <dt className="text-xs text-gray-500">{STATUS_LABEL[s].label}</dt>
                <dd className="text-xl font-semibold text-gray-900">{data.summary[s]}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        {FILTERS.map(f => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilter(f.key)}
            className={filter === f.key
              ? 'rounded-full bg-gray-900 px-3 py-1 text-xs font-semibold text-white'
              : 'rounded-full bg-white px-3 py-1 text-xs font-semibold text-gray-700 ring-1 ring-gray-200 hover:bg-gray-50'}
          >
            {f.label}
          </button>
        ))}
      </div>

      {isLoading && <p className="text-sm text-gray-600">Loading margins…</p>}
      {error && <p className="text-sm text-red-700">Could not load margins: {(error as Error).message}</p>}

      {data && (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-600">
              <tr>
                <th className="px-4 py-2">Item</th>
                <th className="px-4 py-2 text-right">Price</th>
                <th className="px-4 py-2 text-right">Cost (wholesale)</th>
                <th className="px-4 py-2 text-right">Margin</th>
                <th className="px-4 py-2 text-right">COGS %</th>
                <th className="px-4 py-2 text-right">Sold ({data.windowDays}d)</th>
                <th className="px-4 py-2 text-right">Over target ({data.windowDays}d)</th>
                <th className="px-4 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.length === 0 && (
                <tr><td colSpan={8} className="px-4 py-6 text-center text-gray-500">No items match this filter.</td></tr>
              )}
              {rows.map(r => (
                <tr key={r.sellable_id} data-testid="margin-row" data-status={r.status}>
                  <td className="px-4 py-2 font-medium text-gray-900">
                    {r.name}
                    {r.cost_basis === 'stocked' && <span className="ml-2 text-xs font-normal text-gray-500">cost from inventory</span>}
                  </td>
                  <td className="px-4 py-2 text-right">{money(r.price)}</td>
                  <td className="px-4 py-2 text-right">{money(r.recipe_cost)}</td>
                  <td className="px-4 py-2 text-right">{money(r.margin)}</td>
                  <td className={`px-4 py-2 text-right ${r.status === 'above_target' ? 'font-semibold text-red-700' : ''}`}>{pct(r.cogs_pct)}</td>
                  <td className="px-4 py-2 text-right">{r.units_sold}</td>
                  <td className="px-4 py-2 text-right">{r.shortfall > 0 ? money(r.shortfall) : '—'}</td>
                  <td className="px-4 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_LABEL[r.status].chip}`}>
                      {STATUS_LABEL[r.status].label}
                    </span>
                    {(r.status === 'no_recipe' || r.status === 'incomplete_cost') && onOpenRecipes && (
                      <button type="button" onClick={onOpenRecipes} className="ml-2 text-xs font-semibold text-gray-700 underline">
                        Recipes
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
