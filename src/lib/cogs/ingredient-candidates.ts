/**
 * Which inventory rows a recipe line may use (MOK-180).
 *
 * Stock lives on the single row (pack_size 1) of a pack pair, so a pack row is left out when
 * its single row exists. A pack row with no single row (a case of 100 clamshells entered only
 * as the case) stays in, so supplies like it can still be chosen; depletion takes from it.
 * Prepared items are products, not ingredients.
 */
export type CandidateRow = {
  id: string
  item_type?: string | null
  pack_size?: number | string | null
  square_item_id?: string | null
  square_variation_id?: string | null
}

const keyOf = (r: CandidateRow) => r.square_variation_id || r.square_item_id || null

export function recipeIngredientRows<T extends CandidateRow>(rows: T[]): T[] {
  const singleKeys = new Set<string>()
  for (const r of rows) {
    if ((Number(r.pack_size) || 1) === 1) {
      if (r.square_variation_id) singleKeys.add(r.square_variation_id)
      if (r.square_item_id) singleKeys.add(r.square_item_id)
    }
  }
  return rows.filter(r => {
    if (r.item_type === 'prepared') return false
    if ((Number(r.pack_size) || 1) === 1) return true
    const key = keyOf(r)
    return !key || !(singleKeys.has(key) || (r.square_item_id ? singleKeys.has(r.square_item_id) : false))
  })
}
