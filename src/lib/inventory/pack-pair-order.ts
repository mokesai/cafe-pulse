/**
 * MOK-260: list order for the inventory screen. Each pack row of a pack pair goes directly below
 * its single row (pack_size 1, same Square item id), so a pair reads as one item. Everything else
 * keeps the order it came in (by name, from the API).
 */

export interface PackOrderRow {
  id: string
  square_item_id?: string | null
  pack_size?: number | null
  /** Set by the inventory screen: a pack row whose single row exists. */
  is_packaged_variant?: boolean
}

const packSizeOf = (row: PackOrderRow) => (Number(row.pack_size) > 1 ? Number(row.pack_size) : 1)

/**
 * Returns the rows with each paired pack row moved to just after its single row, smallest pack
 * first. A pack row whose single row isn't in `rows` (filtered out by a search, say) stays where
 * it was. `isChild` marks the rows that were placed under a single row, for indenting.
 */
export function orderPackPairs<T extends PackOrderRow>(rows: T[]): Array<T & { isChild: boolean }> {
  const singleIdBySquareId = new Map<string, string>()
  for (const row of rows) {
    if (row.square_item_id && packSizeOf(row) === 1 && !singleIdBySquareId.has(row.square_item_id)) {
      singleIdBySquareId.set(row.square_item_id, row.id)
    }
  }

  const packsBySingleId = new Map<string, T[]>()
  const placedUnderSingle = new Set<string>()
  for (const row of rows) {
    if (!row.is_packaged_variant || !row.square_item_id) continue
    const singleId = singleIdBySquareId.get(row.square_item_id)
    if (!singleId) continue
    const list = packsBySingleId.get(singleId) ?? []
    list.push(row)
    packsBySingleId.set(singleId, list)
    placedUnderSingle.add(row.id)
  }

  const out: Array<T & { isChild: boolean }> = []
  for (const row of rows) {
    if (placedUnderSingle.has(row.id)) continue
    out.push({ ...row, isChild: false })
    const packs = packsBySingleId.get(row.id)
    if (packs) {
      for (const pack of [...packs].sort((a, b) => packSizeOf(a) - packSizeOf(b))) {
        out.push({ ...pack, isChild: true })
      }
    }
  }
  return out
}
