/**
 * Square link state of an inventory row (MOK-255). Shared by the inventory
 * list filter and the edit screen so both describe a row the same way.
 */
export type SquareLinkStatus =
  /** item and stocked variation are known */
  | 'linked'
  /** the Square item is known, but it has several variations and none is chosen */
  | 'needs_variation'
  /** a Square id is stored but couldn't be linked (deleted or recreated in Square) */
  | 'needs_link'
  /** not a Square product (supplies, ingredients): manual placeholder or empty */
  | 'not_in_square'

export interface SquareLinkFields {
  square_item_id?: string | null
  square_catalog_item_id?: string | null
  square_variation_id?: string | null
}

export function isManualSquareId(value: string | null | undefined): boolean {
  return !value || value.trim() === '' || value.startsWith('manual-')
}

export function squareLinkStatus(row: SquareLinkFields): SquareLinkStatus {
  if (row.square_variation_id) return 'linked'
  if (row.square_catalog_item_id) return 'needs_variation'
  if (isManualSquareId(row.square_item_id)) return 'not_in_square'
  return 'needs_link'
}

export const SQUARE_LINK_LABELS: Record<SquareLinkStatus, string> = {
  linked: 'Linked to Square',
  needs_variation: 'Pick a Square variation',
  needs_link: 'Square item not found — relink',
  not_in_square: 'Not a Square item',
}
