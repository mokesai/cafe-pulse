import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Where received stock lands, and how much (MOK-259).
 *
 * Stock lives on the single row (pack_size 1) of a pack pair. A received pack row is moved to
 * its single sibling, found the same way recipe depletion finds it (`stockRowFor`): same tenant,
 * not deleted, square_variation_id first, then square_item_id. A pack row with no single sibling
 * keeps its stock in packs, which is what depletion assumes.
 */

export interface ReceivingRow {
  id: string
  pack_size: number | null
  square_item_id: string | null
  square_variation_id: string | null
  unit_cost: number | null
  created_at?: string | null
}

export type ReceivedUnit = 'pack' | 'piece'

export interface ReceivingTarget {
  matched: ReceivingRow
  target: ReceivingRow
  packSize: number
  /** True when stock goes to the single sibling instead of the matched row. */
  toSingle: boolean
  /** Amount to add to the target row's current_stock. */
  quantityChange: number
}

const round4 = (n: number) => Math.round(n * 10000) / 10000

export function packSizeOf(row: Pick<ReceivingRow, 'pack_size'>): number {
  const n = Number(row.pack_size)
  return Number.isFinite(n) && n > 1 ? n : 1
}

/**
 * The amount to add to the target row.
 * - Received in packs: pieces on a single row (packs × size), packs on a pack row.
 * - Received in pieces: pieces on a single row, packs (pieces ÷ size) on a pack row.
 */
export function receivedQuantity(qty: number, unit: ReceivedUnit, packSize: number, toSingle: boolean): number {
  if (!Number.isFinite(qty)) return 0
  const size = packSize > 1 ? packSize : 1
  if (size === 1) return round4(qty)
  if (toSingle) return round4(unit === 'pack' ? qty * size : qty)
  return round4(unit === 'pack' ? qty : qty / size)
}

/** The single sibling of a pack row among `candidates` (all one tenant's live rows), or null. */
export function pickSingleSibling(matched: ReceivingRow, candidates: ReceivingRow[]): ReceivingRow | null {
  if (packSizeOf(matched) === 1) return null
  const singles = candidates.filter(c => c.id !== matched.id && packSizeOf(c) === 1)
  const oldestFirst = (a: ReceivingRow, b: ReceivingRow) =>
    String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || a.id.localeCompare(b.id)

  let hits: ReceivingRow[] = []
  if (matched.square_variation_id) {
    hits = singles.filter(c => c.square_variation_id === matched.square_variation_id)
  }
  if (hits.length === 0 && matched.square_item_id) {
    hits = singles.filter(c => c.square_item_id === matched.square_item_id)
  }
  if (hits.length === 0) return null
  if (hits.length > 1) {
    console.warn('[receiving] several single rows match a pack row; using the oldest', {
      pack_row: matched.id,
      candidates: hits.map(h => h.id),
    })
  }
  return [...hits].sort(oldestFirst)[0]
}

const ROW_COLUMNS = 'id, pack_size, square_item_id, square_variation_id, unit_cost, created_at'

/**
 * Loads the matched row (tenant-scoped, not deleted) and its single sibling.
 * Returns null when the row isn't the tenant's or is deleted.
 */
export async function resolveReceivingTarget(
  supabase: SupabaseClient,
  tenantId: string,
  matchedItemId: string,
  received: { qty: number; unit: ReceivedUnit },
): Promise<ReceivingTarget | null> {
  const { data: matched, error } = await supabase
    .from('inventory_items')
    .select(ROW_COLUMNS)
    .eq('tenant_id', tenantId)
    .eq('id', matchedItemId)
    .is('deleted_at', null)
    .maybeSingle()
  if (error) throw new Error(`load inventory item ${matchedItemId}: ${error.message}`)
  if (!matched) return null

  const row = matched as ReceivingRow
  const packSize = packSizeOf(row)
  let target = row

  if (packSize > 1 && (row.square_variation_id || row.square_item_id)) {
    const ors = [
      row.square_variation_id ? `square_variation_id.eq."${row.square_variation_id}"` : null,
      row.square_item_id ? `square_item_id.eq."${row.square_item_id}"` : null,
    ].filter(Boolean).join(',')
    const { data: siblings, error: sibErr } = await supabase
      .from('inventory_items')
      .select(ROW_COLUMNS)
      .eq('tenant_id', tenantId)
      .is('deleted_at', null)
      .or(ors)
    if (sibErr) throw new Error(`load single row for ${matchedItemId}: ${sibErr.message}`)
    target = pickSingleSibling(row, (siblings ?? []) as ReceivingRow[]) ?? row
  }

  const toSingle = target.id !== row.id
  return {
    matched: row,
    target,
    packSize,
    toSingle,
    quantityChange: receivedQuantity(received.qty, received.unit, packSize, toSingle),
  }
}

/**
 * Adds received stock through the tenant-checked `increment_inventory_stock` function, which
 * also writes the 'purchase' stock movement. Returns the new stock level.
 */
export async function applyReceivedStock(
  supabase: SupabaseClient,
  tenantId: string,
  args: { itemId: string; quantity: number; notes: string; referenceId: string | null; actorId: string | null; unitCost?: number | null },
): Promise<number> {
  const { data, error } = await supabase.rpc('increment_inventory_stock', {
    p_tenant_id: tenantId,
    p_item_id: args.itemId,
    p_quantity: args.quantity,
    p_notes: args.notes,
    p_reference_id: args.referenceId,
    p_actor_id: args.actorId,
    p_unit_cost: args.unitCost ?? null,
  })
  if (error) throw new Error(`increment stock for ${args.itemId}: ${error.message}`)
  return Number(data)
}
