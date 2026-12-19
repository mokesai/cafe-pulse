/**
 * Catalog sync run by the Square webhook worker (MOK-106).
 *
 * Since MOK-255 catalog sync never creates, renames or deletes inventory rows.
 * Inventory is what the café buys and stocks; people create those rows. Prepared
 * items the café sells live in the Square menu mirror (square_menu_items).
 * Inventory names are supplier-facing (pack rows such as "Jumex ... 24 pk.")
 * and invoice matching relies on them, so Square names don't overwrite them.
 *
 * A catalog change does two things:
 *   1. link unlinked inventory rows to their Square item and variation
 *   2. refresh the Square menu mirror (MOK-151)
 */
import { createServiceClient } from '@/lib/supabase/server'
import type { SquareConfig } from '@/lib/square/types'
import { linkInventoryToSquare, type LinkResult } from '@/lib/square/inventory-links'

export interface SquareCatalogWebhookEvent {
  type: 'catalog.version.updated'
  event_id: string
  created_at: string
  merchant_id: string
  data: {
    type: 'catalog_version'
    object: {
      catalog_version: {
        updated_at: string
      }
    }
  }
}

export interface CatalogSyncResult {
  links: Omit<LinkResult, 'notFound'> & { notFound: number }
  menuSync: { ok: boolean; warnings?: number; error?: string }
}

/**
 * Link inventory rows to Square, then refresh the Square menu mirror. A failed
 * menu mirror refresh is logged and doesn't fail the job.
 */
export async function runCatalogSync(tenantId: string, config: SquareConfig): Promise<CatalogSyncResult> {
  const supabase = createServiceClient()
  const links = await linkInventoryToSquare(supabase, tenantId, config)
  if (links.notFound.length > 0) {
    console.warn(
      `[square-webhook] tenant=${tenantId}: ${links.notFound.length} inventory Square id(s) not found in Square`
    )
  }

  let menuSync: CatalogSyncResult['menuSync']
  try {
    const { syncMenusFromSquare } = await import('@/lib/square/menu-sync')
    const menuSyncResult = await syncMenusFromSquare(supabase, tenantId)
    menuSync = { ok: true, warnings: menuSyncResult.warnings.length }
  } catch (menuSyncError) {
    const message = menuSyncError instanceof Error ? menuSyncError.message : String(menuSyncError)
    console.error(`[square-webhook] menu-sync failed for tenant=${tenantId} (non-fatal): ${message}`)
    menuSync = { ok: false, error: message }
  }

  return { links: { ...links, notFound: links.notFound.length }, menuSync }
}
