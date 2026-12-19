/**
 * Inventory count sync run by the Square webhook worker (MOK-106). Moved from
 * src/app/api/webhooks/square/inventory/route.ts; since MOK-255 it matches
 * rows by Square variation id (see getInventoryItemBySquareId).
 */
import { createServiceClient } from '@/lib/supabase/server'

export interface InventoryCount {
  catalog_object_id: string
  location_id: string
  quantity: string
  state: 'IN_STOCK' | 'SOLD' | 'RETURNED_BY_CUSTOMER' | 'RESERVED_FOR_SALE' | 'SOLD_ONLINE' | 'ORDERED_FROM_VENDOR' | 'RECEIVED_FROM_VENDOR'
}

export interface SquareInventoryWebhookEvent {
  type: 'inventory.count.updated'
  event_id: string
  created_at: string
  merchant_id: string
  data: {
    type: 'inventory_counts'
    object: {
      inventory_counts: InventoryCount[]
    }
  }
}

export interface InventoryItemRecord {
  id: string
  item_name: string
  current_stock: number | null
  minimum_threshold: number
  reorder_point: number
  square_item_id?: string | null
}

export interface InventoryUpdateResult {
  processed: number
  updated: number
  notFound: number
  alertsCreated: number
  totalQuantityChange: number
}


/**
 * Find the inventory row whose stock a Square count describes (MOK-255).
 *
 * Square counts are per variation and count individual units, so only the
 * single row (pack_size = 1) matches. Its pack rows share the same ids and are
 * never updated from Square. Rows not yet linked by the Square link step fall
 * back to the legacy square_item_id. More than one single row for the same
 * variation (e.g. one per supplier) is ambiguous, so nothing is updated.
 */
async function getInventoryItemBySquareId(catalogObjectId: string, tenantId: string) {
  const supabase = createServiceClient()
  const columns = 'id, square_item_id, item_name, current_stock, minimum_threshold, reorder_point'

  let { data, error } = await supabase
    .from('inventory_items')
    .select(columns)
    .eq('tenant_id', tenantId)
    .eq('square_variation_id', catalogObjectId)
    .eq('pack_size', 1)
    .limit(2)

  if (!error && (data ?? []).length === 0) {
    ;({ data, error } = await supabase
      .from('inventory_items')
      .select(columns)
      .eq('tenant_id', tenantId)
      .is('square_variation_id', null)
      .eq('square_item_id', catalogObjectId)
      .eq('pack_size', 1)
      .limit(2))
  }

  if (error) {
    console.warn(`Warning: Error looking up item ${catalogObjectId}:`, error.message)
    return null
  }

  const rows = (data ?? []) as InventoryItemRecord[]
  if (rows.length > 1) {
    console.warn(`⚠️  Several single inventory rows for Square variation ${catalogObjectId}; not updating`)
    return null
  }
  return rows[0] ?? null
}

async function updateInventoryStock(inventoryItem: InventoryItemRecord, newQuantity: number, movementType: string, reference: string, tenantId: string) {
  const previousStock = inventoryItem.current_stock || 0
  const quantityChange = newQuantity - previousStock

  if (quantityChange === 0) {
    return { updated: false, reason: 'No quantity change' }
  }

  try {
    // Update inventory item (scoped to tenant)
    const supabase = createServiceClient()
    const { error: updateError } = await supabase
      .from('inventory_items')
      .update({
        current_stock: newQuantity,
        last_restocked_at: quantityChange > 0 ? new Date().toISOString() : undefined
      })
      .eq('id', inventoryItem.id)
      .eq('tenant_id', tenantId)

    if (updateError) {
      throw new Error(`Failed to update inventory: ${updateError.message}`)
    }

    // Create stock movement record (tenant-scoped)
    const { error: movementError } = await supabase
      .from('stock_movements')
      .insert([{
        tenant_id: tenantId,
        inventory_item_id: inventoryItem.id,
        movement_type: movementType,
        quantity_change: quantityChange,
        previous_stock: previousStock,
        new_stock: newQuantity,
        reference_id: reference,
        notes: `Square webhook update: ${quantityChange > 0 ? '+' : ''}${quantityChange} units`
      }])

    if (movementError) {
      console.warn('Warning: Could not create stock movement:', movementError.message)
    }

    return {
      updated: true,
      quantityChange,
      previousStock,
      newStock: newQuantity
    }
  } catch (error) {
    console.error(`Error updating inventory for ${inventoryItem.item_name}:`, error)
    return { updated: false, error: error instanceof Error ? error.message : 'Unknown error' }
  }
}

async function checkLowStockAlert(inventoryItem: InventoryItemRecord, newQuantity: number, tenantId: string) {
  const { minimum_threshold, reorder_point } = inventoryItem

  let alertLevel = null
  if (newQuantity === 0) {
    alertLevel = 'out_of_stock'
  } else if (newQuantity <= minimum_threshold) {
    alertLevel = 'critical'
  } else if (newQuantity <= reorder_point) {
    alertLevel = 'low'
  }

  if (alertLevel) {
    try {
      // Check if alert already exists for this item (scoped to tenant)
      const supabase = createServiceClient()
      const { data: existingAlert } = await supabase
        .from('low_stock_alerts')
        .select('id')
        .eq('inventory_item_id', inventoryItem.id)
        .eq('tenant_id', tenantId)
        .eq('is_acknowledged', false)
        .maybeSingle()

      if (!existingAlert) {
        // Create new alert (tenant-scoped)
        await supabase
          .from('low_stock_alerts')
          .insert([{
            tenant_id: tenantId,
            inventory_item_id: inventoryItem.id,
            alert_level: alertLevel,
            stock_level: newQuantity,
            threshold_level: alertLevel === 'out_of_stock' ? 0 :
                           alertLevel === 'critical' ? minimum_threshold : reorder_point
          }])

        console.log(`🚨 Created ${alertLevel} stock alert for ${inventoryItem.item_name}`)
        return { alertCreated: true, alertLevel }
      }
    } catch (error) {
      console.warn('Warning: Could not create stock alert:', error instanceof Error ? error.message : 'Unknown error')
    }
  }

  return { alertCreated: false }
}

async function processInventoryUpdates(locationId: string, inventoryCounts: InventoryCount[], eventId: string, tenantId: string): Promise<InventoryUpdateResult> {
  const results: InventoryUpdateResult = {
    processed: 0,
    updated: 0,
    notFound: 0,
    alertsCreated: 0,
    totalQuantityChange: 0
  }

  console.log(`📊 Processing ${inventoryCounts.length} inventory updates...`)

  for (const count of inventoryCounts) {
    // Only process updates for our configured location
    if (count.location_id !== locationId) {
      console.log(`⏩ Skipping update for different location: ${count.location_id}`)
      continue
    }

    results.processed++
    const newQuantity = parseInt(count.quantity, 10)

    // Find corresponding inventory item (tenant-scoped)
    const inventoryItem = await getInventoryItemBySquareId(count.catalog_object_id, tenantId)

    if (!inventoryItem) {
      console.log(`⚠️  Item not found in inventory: ${count.catalog_object_id}`)
      results.notFound++
      continue
    }

    // Determine movement type based on quantity change and state
    let movementType = 'adjustment'
    if (count.state === 'SOLD' || count.state === 'SOLD_ONLINE') {
      movementType = 'sale'
    } else if (count.state === 'RECEIVED_FROM_VENDOR') {
      movementType = 'purchase'
    }

    // Update inventory stock (tenant-scoped)
    const updateResult = await updateInventoryStock(
      inventoryItem,
      newQuantity,
      movementType,
      `SQUARE_WEBHOOK_${eventId}`,
      tenantId
    )

    if (updateResult.updated) {
      results.updated++
      results.totalQuantityChange += Math.abs(updateResult.quantityChange || 0)

      console.log(`✨ Updated ${inventoryItem.item_name}: ${updateResult.previousStock} → ${updateResult.newStock}`)

      // Check for low stock alerts (tenant-scoped)
      const alertResult = await checkLowStockAlert(inventoryItem, newQuantity, tenantId)
      if (alertResult.alertCreated) {
        results.alertsCreated++
      }
    }
  }

  return results
}


export { processInventoryUpdates }
