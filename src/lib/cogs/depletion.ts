/**
 * Turn the ingredients a sale line used into stock movements (MOK-179).
 */
import type { RecipeData, ResolvedIngredient } from '@/lib/cogs/recipe-resolver'

export type DepletionMovement = {
  sales_transaction_item_id: string
  inventory_item_id: string
  /** Amount to deduct, positive, in the inventory row's unit. */
  quantity: number
  unit_cost: number
  reference_id: string
  notes: string
}

/**
 * The row whose stock a recipe ingredient should come out of. Stock lives on the single row
 * (pack_size 1), so a recipe line that points at a pack row is moved to its single sibling,
 * the row sharing the same Square link. With no single sibling the pack row is used.
 */
export function stockRowFor(data: RecipeData, inventoryItemId: string): string {
  const row = data.inventoryById.get(inventoryItemId)
  if (!row || row.pack_size <= 1) return inventoryItemId
  for (const candidate of data.inventoryById.values()) {
    if (candidate.pack_size !== 1 || candidate.id === row.id) continue
    if (row.square_variation_id && candidate.square_variation_id === row.square_variation_id) return candidate.id
    if (!row.square_variation_id && row.square_item_id && candidate.square_item_id === row.square_item_id) {
      return candidate.id
    }
  }
  return inventoryItemId
}

const round4 = (n: number) => Math.round(n * 10000) / 10000

/**
 * One movement per stock row per sale line. The same ingredient in the base recipe and in a
 * modifier (milk + extra milk) is added together, which is what the idempotency key expects.
 */
export function buildDepletionMovements(
  data: RecipeData,
  ingredients: ResolvedIngredient[],
  ctx: { salesTransactionItemId: string; orderId: string; lineName: string },
): DepletionMovement[] {
  const totals = new Map<string, { quantity: number; unit_cost: number }>()
  for (const ing of ingredients) {
    if (!Number.isFinite(ing.quantity) || ing.quantity <= 0) continue
    const id = stockRowFor(data, ing.inventory_item_id)
    const unitCost = data.inventoryById.get(id)?.unit_cost ?? ing.unit_cost
    const existing = totals.get(id)
    if (existing) existing.quantity += ing.quantity
    else totals.set(id, { quantity: ing.quantity, unit_cost: unitCost })
  }

  return [...totals.entries()]
    .map(([inventoryItemId, t]) => ({
      sales_transaction_item_id: ctx.salesTransactionItemId,
      inventory_item_id: inventoryItemId,
      quantity: round4(t.quantity),
      unit_cost: t.unit_cost,
      reference_id: ctx.orderId,
      notes: `Recipe depletion: ${ctx.lineName}`,
    }))
    .filter(m => m.quantity > 0)
}
