/**
 * MOK-260: input checks and preview math for "Add Single-Unit Row", which turns a box-counted
 * inventory row into a pack pair (see the add_single_unit_row database function).
 *
 * The database function checks everything again; these give the operator a clear message
 * before the request is sent, and keep the dialog's preview and the server in agreement.
 */

export interface AddSingleUnitInput {
  /** Pieces per box. Omitted for a row that is already a pack (its own pack_size is used). */
  pack_size: number | null
  /** Name of the new single-unit row. */
  single_name: string
  /** Low-stock levels for the single row, in pieces. Omitted: the box levels × pieces per box. */
  minimum_threshold: number | null
  reorder_point: number | null
}

export const MAX_SINGLE_NAME_LENGTH = 200

function optionalNumber(value: unknown): number | null | undefined {
  if (value === undefined || value === null || value === '') return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : undefined
}

/** Validate the request body. Returns the cleaned input or a message for the operator. */
export function parseAddSingleUnitInput(body: unknown): AddSingleUnitInput | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>

  const packSize = optionalNumber(b.pack_size)
  if (packSize === undefined) return { error: 'Pieces per box must be a number.' }
  if (packSize !== null && packSize <= 1) return { error: 'Pieces per box must be more than 1.' }

  const singleName = typeof b.single_name === 'string' ? b.single_name.trim() : ''
  if (!singleName) return { error: 'Enter a name for the single-unit row.' }
  if (singleName.length > MAX_SINGLE_NAME_LENGTH) {
    return { error: `The name can be at most ${MAX_SINGLE_NAME_LENGTH} characters.` }
  }

  const min = optionalNumber(b.minimum_threshold)
  const reorder = optionalNumber(b.reorder_point)
  for (const [label, v] of [['Minimum', min], ['Reorder point', reorder]] as const) {
    if (v === undefined || (v !== null && (!Number.isInteger(v) || v < 0))) {
      return { error: `${label} must be a whole number, 0 or more.` }
    }
  }
  if (min != null && reorder != null && reorder < min) {
    return { error: 'Reorder point must be at least the minimum.' }
  }

  return {
    pack_size: packSize,
    single_name: singleName,
    minimum_threshold: min ?? null,
    reorder_point: reorder ?? null,
  }
}

/** A trailing count in a product name: ", 2000ct", ", 2,400 ct", " (12 pk)", " 500 count". */
const TRAILING_COUNT_RE = /\s*,?\s*\(?(\d[\d,]*)\s*(ct|count|pk|pack|pcs?)\.?\)?\s*$/i

/**
 * A starting name for the single row: the pack name without its trailing count.
 * The operator can change it.
 */
export function suggestSingleName(packName: string): string {
  const trimmed = packName.replace(TRAILING_COUNT_RE, '').trim()
  return trimmed || packName
}

/**
 * Pieces per box read from the name's trailing count ("…, 2,400 ct" → 2400), or null when the
 * name has none or it is not more than 1. Only a starting value: the operator confirms it.
 */
export function countFromName(packName: string): number | null {
  const match = packName.match(TRAILING_COUNT_RE)
  if (!match) return null
  const n = Number(match[1].replace(/,/g, ''))
  return Number.isInteger(n) && n > 1 ? n : null
}

const round4 = (n: number) => Math.round(n * 10000) / 10000

export interface SingleUnitPreview {
  packSize: number
  boxPrice: number
  pieceCost: number
  boxesMoved: number
  singleStock: number
  /** Default low-stock levels for the single row: the box levels × pieces per box. */
  defaultMinimum: number
  defaultReorder: number
  valueBefore: number
  valueAfter: number
}

/**
 * What the split will produce, worked out the same way as add_single_unit_row: box price from
 * package_cost, else unit_cost (per box on a pack_size 1 row, per piece on a pack row).
 */
export function previewSingleUnit(
  row: {
    pack_size?: number | null
    unit_cost?: number | null
    package_cost?: number | null
    current_stock?: number | null
    minimum_threshold?: number | null
    reorder_point?: number | null
  },
  piecesPerBox: number
): SingleUnitPreview {
  const rowPack = Number(row.pack_size) > 1 ? Number(row.pack_size) : 1
  const size = rowPack > 1 ? rowPack : piecesPerBox
  const unitCost = Number(row.unit_cost) || 0
  const boxPrice = round4(row.package_cost != null ? Number(row.package_cost) : rowPack > 1 ? unitCost * rowPack : unitCost)
  const pieceCost = size > 0 ? round4(boxPrice / size) : 0
  const boxes = Number(row.current_stock) || 0
  const singleStock = boxes * size
  return {
    packSize: size,
    boxPrice,
    pieceCost,
    boxesMoved: boxes,
    singleStock,
    // Rounded like the function's ::integer cast.
    defaultMinimum: Math.round((Number(row.minimum_threshold) || 0) * size),
    defaultReorder: Math.round((Number(row.reorder_point) || 0) * size),
    valueBefore: Math.round(boxes * boxPrice * 100) / 100,
    valueAfter: Math.round(singleStock * pieceCost * 100) / 100,
  }
}
