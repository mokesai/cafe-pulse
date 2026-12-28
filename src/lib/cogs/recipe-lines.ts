/**
 * Validate recipe lines before they become an approved recipe (MOK-180).
 *
 * Every line must name a live inventory item of this tenant, a positive quantity, a supported
 * unit, a loss % from 0 to 100, and a unit that can actually come off that item's stock.
 * A line that could never be converted would be skipped at every sale, so it is refused here
 * with a message that says how to fix it.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { RECIPE_UNITS, toStockQty, toUnit, type InventoryInfo } from '@/lib/cogs/recipe-resolver'

export type RecipeLineInput = {
  inventory_item_id: string
  qty: number
  unit: string
  loss_pct: number
}

export type RecipeLineCheck =
  | { ok: true; lines: RecipeLineInput[] }
  | { ok: false; errors: string[] }

type StockRow = InventoryInfo & { item_name: string }

/** Pure part: check lines against already-loaded stock rows. */
export function checkRecipeLines(raw: unknown, stock: Map<string, StockRow>): RecipeLineCheck {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, errors: ['A recipe needs at least one ingredient.'] }
  const errors: string[] = []
  const lines: RecipeLineInput[] = []
  const seen = new Set<string>()

  raw.forEach((entry, i) => {
    const n = i + 1
    const r = (entry ?? {}) as Record<string, unknown>
    const id = typeof r.inventory_item_id === 'string' ? r.inventory_item_id : ''
    const item = stock.get(id)
    const qty = Number(r.qty ?? r.quantity)
    const unit = toUnit(r.unit)
    const loss = r.loss_pct === undefined || r.loss_pct === null || r.loss_pct === '' ? 0 : Number(r.loss_pct)

    if (!item) { errors.push(`Line ${n}: choose an inventory item.`); return }
    if (seen.has(id)) { errors.push(`Line ${n}: ${item.item_name} is listed twice.`); return }
    seen.add(id)
    if (!Number.isFinite(qty) || qty <= 0) { errors.push(`Line ${n} (${item.item_name}): quantity must be more than 0.`); return }
    if (!unit) { errors.push(`Line ${n} (${item.item_name}): unit must be one of ${RECIPE_UNITS.join(', ')}.`); return }
    if (!Number.isFinite(loss) || loss < 0 || loss > 100) { errors.push(`Line ${n} (${item.item_name}): loss % must be 0 to 100.`); return }
    if (toStockQty(qty, unit, item) === null) {
      const stockUnit = item.unit_type ?? 'unknown'
      errors.push(
        `Line ${n} (${item.item_name}): ${unit} can't come off stock counted in ${stockUnit}.` +
          (stockUnit === 'each' ? ' Set the item\'s size per unit (e.g. 750 ml) or use "each".' : ''),
      )
      return
    }
    lines.push({ inventory_item_id: id, qty, unit, loss_pct: loss })
  })

  return errors.length ? { ok: false, errors } : { ok: true, lines }
}

/** Load the tenant's live inventory rows named in the lines, then check them. */
export async function validateRecipeLines(
  supabase: SupabaseClient,
  tenantId: string,
  raw: unknown,
): Promise<RecipeLineCheck> {
  const ids = Array.isArray(raw)
    ? [...new Set(raw.map(r => (r as Record<string, unknown>)?.inventory_item_id).filter((v): v is string => typeof v === 'string'))]
    : []
  const stock = new Map<string, StockRow>()
  if (ids.length) {
    const { data, error } = await supabase
      .from('inventory_items')
      .select('id, item_name, unit_cost, unit_type, pack_size, square_item_id, square_variation_id, content_qty, content_unit')
      .eq('tenant_id', tenantId)
      .is('deleted_at', null)
      .in('id', ids)
    if (error) throw new Error(error.message)
    for (const r of data ?? []) {
      stock.set(r.id, {
        id: r.id,
        item_name: r.item_name,
        unit_cost: Number(r.unit_cost ?? 0),
        unit_type: toUnit(r.unit_type),
        pack_size: Number(r.pack_size) || 1,
        square_item_id: r.square_item_id ?? null,
        square_variation_id: r.square_variation_id ?? null,
        content_qty: r.content_qty !== null && r.content_qty !== undefined ? Number(r.content_qty) : null,
        content_unit: toUnit(r.content_unit),
      })
    }
  }
  return checkRecipeLines(raw, stock)
}
