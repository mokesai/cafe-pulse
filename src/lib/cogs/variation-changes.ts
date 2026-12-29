/**
 * Per-variation changes on an AI recipe draft (MOK-261).
 *
 * A recipe belongs to a product; its variations (sizes, multi-packs, flavours) differ from it by
 * a few changes: swap the cup, scale the milk, add a shot, swap the filling. These are stored on
 * the draft as a plan and, on approval, become cogs_sellable_recipe_overrides and their ops,
 * which the sale-time resolver already applies (applyOverrideOps).
 */

export type VariationOpType = 'add' | 'remove' | 'replace' | 'multiplier'

export type VariationOp = {
  op_type: VariationOpType
  /** Item the op acts on: removed, replaced or scaled. Null for a whole-recipe multiplier. */
  target_inventory_item_id: string | null
  /** Item added, or the replacement. */
  new_inventory_item_id: string | null
  qty: number | null
  unit: string | null
  multiplier: number | null
}

export type VariationChange = { sellable_id: string; name: string; ops: VariationOp[] }

export type VariationPlan = { base_sellable_id: string | null; variations: VariationChange[] }

export const MAX_MULTIPLIER = 10

type Sellable = { id: string; name: string }

const OP_TYPES = new Set<VariationOpType>(['add', 'remove', 'replace', 'multiplier'])
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null)

/**
 * Turn the model's (or the reviewer's) variation output into a plan, dropping anything that
 * can't be applied safely. Returns the plan and a note for each dropped part.
 *
 * - variations must be this product's sellables, other than the base;
 * - item ids must be among the allowed ids (the prompt's candidates, or the tenant's stock);
 * - remove/replace/scaled targets must be in the base recipe;
 * - multipliers must be > 0 and <= MAX_MULTIPLIER; add/replace need a positive qty and a unit
 *   (replace may leave them out to keep the base line's amount).
 */
export function parseVariationPlan(
  raw: unknown,
  ctx: { sellables: Sellable[]; allowedItemIds: Set<string>; baseItemIds: Set<string> },
): { plan: VariationPlan; dropped: string[] } {
  const dropped: string[] = []
  const r = (raw ?? {}) as Record<string, unknown>
  const byId = new Map(ctx.sellables.map(s => [s.id, s]))
  const baseId = str(r.base_variation_id ?? r.base_sellable_id)
  const base_sellable_id = baseId && byId.has(baseId) ? baseId : null

  const variations: VariationChange[] = []
  const seen = new Set<string>()
  for (const entry of Array.isArray(r.variations) ? r.variations : []) {
    const v = (entry ?? {}) as Record<string, unknown>
    const sid = str(v.variation_id ?? v.sellable_id)
    const sellable = sid ? byId.get(sid) : undefined
    if (!sellable) { dropped.push('A change for an unknown variation was left out.'); continue }
    if (sellable.id === base_sellable_id || seen.has(sellable.id)) continue
    seen.add(sellable.id)

    const ops: VariationOp[] = []
    for (const o of Array.isArray(v.changes ?? v.ops) ? ((v.changes ?? v.ops) as unknown[]) : []) {
      const op = (o ?? {}) as Record<string, unknown>
      const type = str(op.op ?? op.op_type) as VariationOpType | null
      const target = str(op.target_inventory_item_id)
      const added = str(op.new_inventory_item_id)
      const qty = num(op.quantity ?? op.qty)
      const unit = str(op.unit)?.toLowerCase() ?? null
      const mult = num(op.multiplier)
      const why = (msg: string) => dropped.push(`${sellable.name}: ${msg}`)

      if (!type || !OP_TYPES.has(type)) { why('an unknown kind of change was left out.'); continue }
      if (target && !ctx.baseItemIds.has(target)) { why('a change to an item not in the base recipe was left out.'); continue }
      if (added && !ctx.allowedItemIds.has(added)) { why('a change naming an unknown item was left out.'); continue }

      if (type === 'remove') {
        if (!target) { why('a removal with no item was left out.'); continue }
        ops.push({ op_type: type, target_inventory_item_id: target, new_inventory_item_id: null, qty: null, unit: null, multiplier: null })
      } else if (type === 'multiplier') {
        if (mult === null || mult <= 0 || mult > MAX_MULTIPLIER) { why(`a scale outside 0–${MAX_MULTIPLIER} was left out.`); continue }
        ops.push({ op_type: type, target_inventory_item_id: target, new_inventory_item_id: null, qty: null, unit: null, multiplier: mult })
      } else if (type === 'replace') {
        if (!target || !added) { why('a swap missing an item was left out.'); continue }
        const hasAmount = qty !== null && qty > 0 && !!unit
        ops.push({ op_type: type, target_inventory_item_id: target, new_inventory_item_id: added, qty: hasAmount ? qty : null, unit: hasAmount ? unit : null, multiplier: null })
      } else {
        if (!added || qty === null || qty <= 0 || !unit) { why('an addition missing its item, amount or unit was left out.'); continue }
        ops.push({ op_type: type, target_inventory_item_id: null, new_inventory_item_id: added, qty, unit, multiplier: null })
      }
    }
    if (ops.length) variations.push({ sellable_id: sellable.id, name: sellable.name, ops })
  }
  return { plan: { base_sellable_id, variations }, dropped }
}

const fmt = (n: number) => String(Math.round(n * 1000) / 1000)

/** One op in plain words, e.g. "Grande cup → Venti cup", "Whole milk × 1.25", "+ 9 g Espresso beans". */
export function describeOp(op: VariationOp, nameOf: (id: string | null) => string): string {
  switch (op.op_type) {
    case 'remove':
      return `no ${nameOf(op.target_inventory_item_id)}`
    case 'multiplier':
      return op.target_inventory_item_id ? `${nameOf(op.target_inventory_item_id)} × ${fmt(op.multiplier ?? 1)}` : `everything × ${fmt(op.multiplier ?? 1)}`
    case 'replace':
      return `${nameOf(op.target_inventory_item_id)} → ${nameOf(op.new_inventory_item_id)}` +
        (op.qty !== null && op.unit ? ` (${fmt(op.qty)} ${op.unit})` : '')
    case 'add':
      return `+ ${fmt(op.qty ?? 0)} ${op.unit ?? ''} ${nameOf(op.new_inventory_item_id)}`.replace(/\s+/g, ' ')
  }
}
