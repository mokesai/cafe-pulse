/**
 * Review-form helpers for AI recipe estimates (MOK-180), kept free of React so they can be
 * unit-tested.
 */
export type EstimateLine = {
  inventory_item_id: string
  item_name?: string
  quantity: number
  unit: string
  confidence?: number
  notes?: string
}

export type DraftLine = {
  inventory_item_id: string
  qty: string
  unit: string
  loss_pct: string
  confidence?: number
  notes?: string
}

export function draftFromEstimate(lines: EstimateLine[] | null | undefined): DraftLine[] {
  return (lines ?? []).map(l => ({
    inventory_item_id: l.inventory_item_id,
    qty: String(l.quantity),
    unit: l.unit,
    loss_pct: '0',
    confidence: l.confidence,
    notes: l.notes,
  }))
}

const comparable = (lines: DraftLine[]) =>
  JSON.stringify(lines.map(l => [l.inventory_item_id, l.qty, l.unit, l.loss_pct]))

/** True when the operator changed, added or removed any line. */
export function isEdited(draft: DraftLine[], initial: DraftLine[]): boolean {
  return comparable(draft) !== comparable(initial)
}

/** The approve request body for the current draft. Blank loss % means 0. */
export function approvalPayload(draft: DraftLine[]) {
  return {
    approved_ingredients: draft.map(l => ({
      inventory_item_id: l.inventory_item_id,
      qty: Number(l.qty),
      unit: l.unit,
      loss_pct: l.loss_pct.trim() === '' ? 0 : Number(l.loss_pct),
    })),
  }
}
