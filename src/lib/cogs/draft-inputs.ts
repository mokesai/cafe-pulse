/**
 * What an AI recipe draft is built from (MOK-262).
 *
 * - A tenant needs a minimum of ingredients and supplies before drafting is worth an AI call.
 * - Each product's prompt gets ingredients and supplies, plus only the prepackaged items whose
 *   name shares a word with the product, capped so large inventories stay cheap and focused.
 * - A fingerprint of the recipe-relevant inventory is saved with each draft, so the review queue
 *   can tell when inventory changed after the draft was made.
 */
import { createHash } from 'node:crypto'

export const MIN_RECIPE_CANDIDATES = 5
export const MAX_PROMPT_CANDIDATES = 150
export const LOW_CONFIDENCE = 0.4

export class InsufficientInventoryError extends Error {
  constructor(public readonly count: number) {
    super(
      `Only ${count} ingredient or supply item${count === 1 ? '' : 's'} in inventory. ` +
        `Add at least ${MIN_RECIPE_CANDIDATES} ingredients and supplies before generating recipes.`,
    )
    this.name = 'InsufficientInventoryError'
  }
}

type Typed = { item_name: string; item_type?: string | null; is_ingredient?: boolean }

const isIngredient = (c: Typed) => c.item_type === 'ingredient' || (!c.item_type && !!c.is_ingredient)
const isSupply = (c: Typed) => c.item_type === 'supply'

/** Items that can be part of most recipes: ingredients and supplies. */
export function coreCandidateCount(candidates: Typed[]): number {
  return candidates.filter(c => isIngredient(c) || isSupply(c)).length
}

export function assertEnoughInventory(candidates: Typed[]): void {
  const n = coreCandidateCount(candidates)
  if (n < MIN_RECIPE_CANDIDATES) throw new InsufficientInventoryError(n)
}

const STOP = new Set(['with', 'and', 'the', 'each', 'pack', 'small', 'large', 'medium', 'regular'])
function words(s: string | null | undefined): Set<string> {
  return new Set(
    (s ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(w => w.length >= 4 && !STOP.has(w))
      .map(w => (w.endsWith('s') && w.length > 4 ? w.slice(0, -1) : w)),
  )
}

/** The candidates one product's prompt should see, most useful first, at most `max`. */
export function selectCandidatesForProduct<T extends Typed>(
  all: T[],
  product: { name: string; category?: string | null },
  max = MAX_PROMPT_CANDIDATES,
): T[] {
  const productWords = words(`${product.name} ${product.category ?? ''}`)
  const ingredients: T[] = []
  const supplies: T[] = []
  const matched: T[] = []
  for (const c of all) {
    if (isIngredient(c)) ingredients.push(c)
    else if (isSupply(c)) supplies.push(c)
    else if ([...words(c.item_name)].some(w => productWords.has(w))) matched.push(c)
  }
  return [...ingredients, ...supplies, ...matched].slice(0, max)
}

type FingerprintRow = {
  id: string
  item_name: string
  unit_type?: string | null
  item_type?: string | null
  content_qty?: number | string | null
  content_unit?: string | null
}

/** Stable hash of the recipe-relevant inventory. Stock levels and costs don't change it. */
export function inventoryFingerprint(rows: FingerprintRow[]): string {
  const lines = rows
    .map(r =>
      [
        r.id,
        r.item_name,
        r.unit_type ?? '',
        r.item_type ?? '',
        r.content_qty === null || r.content_qty === undefined ? '' : String(Number(r.content_qty)),
        r.content_unit ?? '',
      ].join('|'),
    )
    .sort()
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16)
}
