/**
 * Square link step for inventory rows (MOK-255).
 *
 * Inventory rows are created by people (Admin UI, invoices, uploads), never by
 * catalog sync. This step only fills in which Square item and variation a row
 * belongs to, so stock counts from Square can find it:
 *
 *   square_catalog_item_id  parent Square ITEM id
 *   square_variation_id     Square ITEM_VARIATION id (stock is kept per variation)
 *
 * It reads the legacy square_item_id of rows that aren't linked yet, looks those
 * ids up in Square, and writes both columns. A legacy id may be a variation id
 * or an item id; an item with several variations gets only its item id, because
 * we can't tell which variation is stocked. 'manual-...' placeholders are skipped.
 */
import type { createServiceClient } from '@/lib/supabase/server'
import type { SquareConfig } from '@/lib/square/types'

type ServiceClient = ReturnType<typeof createServiceClient>

const SQUARE_VERSION = '2024-12-18'
const BATCH_RETRIEVE_LIMIT = 1000

/** Square catalog object ids are upper-case base32-style strings. */
const SQUARE_ID_PATTERN = /^[A-Z0-9]{16,40}$/

export function looksLikeSquareId(value: string | null | undefined): value is string {
  return !!value && SQUARE_ID_PATTERN.test(value)
}

export interface CatalogObjectLite {
  id: string
  type: string
  is_deleted?: boolean
  item_data?: { variations?: { id: string; is_deleted?: boolean }[] }
  item_variation_data?: { item_id?: string }
}

export interface SquareLink {
  catalogItemId: string
  /** null when the item has several variations and the stocked one is unknown */
  variationId: string | null
}

/**
 * Map each retrieved catalog object id to its item and variation ids.
 * Pure: no I/O, so it is unit tested directly.
 */
export function deriveSquareLinks(objects: CatalogObjectLite[]): Map<string, SquareLink> {
  const links = new Map<string, SquareLink>()
  for (const obj of objects) {
    if (obj.is_deleted) continue
    if (obj.type === 'ITEM_VARIATION' && obj.item_variation_data?.item_id) {
      links.set(obj.id, { catalogItemId: obj.item_variation_data.item_id, variationId: obj.id })
    } else if (obj.type === 'ITEM') {
      const variations = (obj.item_data?.variations ?? []).filter((v) => !v.is_deleted)
      links.set(obj.id, {
        catalogItemId: obj.id,
        variationId: variations.length === 1 ? variations[0].id : null,
      })
    }
  }
  return links
}

async function batchRetrieveCatalogObjects(config: SquareConfig, ids: string[]): Promise<CatalogObjectLite[]> {
  const baseUrl = config.environment === 'production'
    ? 'https://connect.squareup.com'
    : 'https://connect.squareupsandbox.com'

  const objects: CatalogObjectLite[] = []
  for (let i = 0; i < ids.length; i += BATCH_RETRIEVE_LIMIT) {
    const chunk = ids.slice(i, i + BATCH_RETRIEVE_LIMIT)
    const response = await fetch(`${baseUrl}/v2/catalog/batch-retrieve`, {
      method: 'POST',
      headers: {
        'Square-Version': SQUARE_VERSION,
        'Authorization': `Bearer ${config.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ object_ids: chunk, include_related_objects: false }),
    })
    if (!response.ok) {
      const body = await response.text()
      throw new Error(`Square catalog batch-retrieve failed: ${response.status} ${body.slice(0, 300)}`)
    }
    const data = (await response.json()) as { objects?: CatalogObjectLite[] }
    objects.push(...(data.objects ?? []))
  }
  return objects
}

export interface LinkResult {
  /** unlinked rows with a Square-looking legacy id that were looked up */
  checked: number
  /** rows that got both ids */
  linked: number
  /** rows that got only the item id (item has several variations) */
  itemOnly: number
  /** legacy ids Square doesn't know (deleted items, typos) */
  notFound: { squareItemId: string; itemNames: string[] }[]
  dryRun: boolean
}

/**
 * Fill square_catalog_item_id / square_variation_id for one tenant's unlinked
 * rows. Never creates or deletes rows and never changes names, stock or suppliers.
 */
export async function linkInventoryToSquare(
  supabase: ServiceClient,
  tenantId: string,
  config: SquareConfig,
  opts: { dryRun?: boolean } = {}
): Promise<LinkResult> {
  const dryRun = opts.dryRun ?? false

  const { data, error } = await supabase
    .from('inventory_items')
    .select('id, item_name, square_item_id')
    .eq('tenant_id', tenantId)
    .is('square_catalog_item_id', null)
  if (error) throw new Error(`Failed to read inventory items: ${error.message}`)

  const namesById = new Map<string, string[]>()
  for (const row of (data ?? []) as { id: string; item_name: string; square_item_id: string | null }[]) {
    if (!looksLikeSquareId(row.square_item_id)) continue
    const names = namesById.get(row.square_item_id) ?? []
    names.push(row.item_name)
    namesById.set(row.square_item_id, names)
  }

  const ids = [...namesById.keys()]
  const result: LinkResult = { checked: 0, linked: 0, itemOnly: 0, notFound: [], dryRun }
  if (ids.length === 0) return result

  const links = deriveSquareLinks(await batchRetrieveCatalogObjects(config, ids))

  for (const squareItemId of ids) {
    const rows = namesById.get(squareItemId) ?? []
    result.checked += rows.length
    const link = links.get(squareItemId)
    if (!link) {
      result.notFound.push({ squareItemId, itemNames: rows })
      continue
    }

    if (!dryRun) {
      const { error: updateError } = await supabase
        .from('inventory_items')
        .update({ square_catalog_item_id: link.catalogItemId, square_variation_id: link.variationId })
        .eq('tenant_id', tenantId)
        .eq('square_item_id', squareItemId)
        .is('square_catalog_item_id', null)
      if (updateError) throw new Error(`Failed to link ${squareItemId}: ${updateError.message}`)
    }

    if (link.variationId) result.linked += rows.length
    else result.itemOnly += rows.length
  }

  return result
}
