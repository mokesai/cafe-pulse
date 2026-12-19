/**
 * Catalog sync run by the Square webhook worker (MOK-106). Moved unchanged
 * from src/app/api/webhooks/square/catalog/route.ts, except where noted.
 */
import { createServiceClient } from '@/lib/supabase/server'
import type { SquareConfig } from '@/lib/square/types'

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

export interface CatalogCategoryData {
  name?: string
  description?: string
  ordinal?: number
  parent_category?: {
    id: string
  }
}

export interface CatalogItemVariation {
  id: string
  item_variation_data?: {
    name?: string
    price_money?: { amount?: number }
  }
}

export interface CatalogItemData {
  name?: string
  description?: string
  categories?: { id: string }[]
  category_id?: string
  variations?: CatalogItemVariation[]
  image_ids?: string[]
  is_deleted?: boolean
  is_archived?: boolean
  modifier_list_info?: {
    modifier_list_id: string
    name?: string
  }[]
}

export interface CatalogObject {
  id: string
  type: string
  item_data?: CatalogItemData
  category_data?: CatalogCategoryData
  is_deleted?: boolean
  present_at_all_locations?: boolean
}

export interface CatalogResponse {
  objects?: CatalogObject[]
}

export interface SupplierRecord {
  id: string
  name?: string | null
}

export interface ExistingInventoryItem {
  id: string
  square_item_id: string | null
  item_name: string
  updated_at?: string
  notes?: string | null
}

export interface InventoryDefaults {
  current_stock: number
  minimum_threshold: number
  reorder_point: number
  unit_type: string
  is_ingredient: boolean
  location: string
}

export interface SyncResult {
  newItems: number
  updatedItems: number
  categories: number
}

export interface CatalogSearchRequest {
  object_types: string[]
  include_related_objects: boolean
  begin_time?: string
}

const isItemObject = (obj: CatalogObject): obj is CatalogObject & { item_data: CatalogItemData } =>
  obj.type === 'ITEM' && !!obj.item_data

const isCategoryObject = (
  obj: CatalogObject
): obj is CatalogObject & { category_data: CatalogCategoryData } =>
  obj.type === 'CATEGORY' && !!obj.category_data

function makeSquareHeaders(config: SquareConfig) {
  return {
    'Square-Version': '2024-12-18',
    'Authorization': `Bearer ${config.accessToken}`,
    'Content-Type': 'application/json'
  }
}

async function getLastCatalogSync(tenantId: string) {
  try {
    const supabase = createServiceClient()
    const { data: lastSync, error } = await supabase
      .from('webhook_events')
      .select('processed_at, event_data')
      .eq('tenant_id', tenantId)
      .eq('event_type', 'catalog.version.updated')
      .order('processed_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (error) {
      console.warn('Warning: Could not fetch last catalog sync time')
      return null
    }

    return lastSync?.processed_at ? new Date(lastSync.processed_at) : null
  } catch (error) {
    console.warn('Warning: Could not fetch last catalog sync time', error)
    return null
  }
}

async function fetchCatalogChanges(config: SquareConfig, sinceTimestamp?: Date): Promise<CatalogResponse> {
  try {
    const baseUrl = config.environment === 'production'
      ? 'https://connect.squareup.com'
      : 'https://connect.squareupsandbox.com'

    const query: CatalogSearchRequest = {
      object_types: ['ITEM', 'CATEGORY'],
      include_related_objects: true
    }

    // If we have a timestamp, only fetch changes since then
    if (sinceTimestamp) {
      query.begin_time = sinceTimestamp.toISOString()
    }

    const response = await fetch(`${baseUrl}/v2/catalog/search`, {
      method: 'POST',
      headers: makeSquareHeaders(config),
      body: JSON.stringify(query)
    })

    if (!response.ok) {
      const errorData = await response.text()
      throw new Error(`Square API error: ${response.status} ${errorData}`)
    }

    return await response.json()
  } catch (error) {
    console.error('Error fetching catalog changes:', error)
    throw error
  }
}

async function syncCatalogChanges(tenantId: string, catalogData: CatalogResponse): Promise<SyncResult> {
  if (!catalogData.objects || catalogData.objects.length === 0) {
    return { newItems: 0, updatedItems: 0, categories: 0 }
  }

  const categories = catalogData.objects.filter(isCategoryObject)
  const items = catalogData.objects.filter(isItemObject)

  let newItems = 0
  let updatedItems = 0

  // Get existing inventory items for this tenant
  const supabase = createServiceClient()
  const { data: existingItemsRaw, error } = await supabase
    .from('inventory_items')
    .select('id, square_item_id, item_name, updated_at, notes')
    .eq('tenant_id', tenantId)

  if (error) {
    throw new Error(`Failed to fetch existing inventory: ${error.message}`)
  }

  const existingItems = (existingItemsRaw || []) as ExistingInventoryItem[]

  const existingItemMap = new Map()
  existingItems.forEach(item => {
    if (item.square_item_id) {
      existingItemMap.set(item.square_item_id, item)
    }
  })

  // Get supplier mappings for this tenant
  const { data: suppliersRaw, error: supplierError } = await supabase
    .from('suppliers')
    .select('id, name')
    .eq('tenant_id', tenantId)

  if (supplierError) {
    throw new Error(`Failed to fetch suppliers: ${supplierError.message}`)
  }
  const suppliers = (suppliersRaw || []) as SupplierRecord[]

  // Process catalog items
  for (const item of items) {
    const existingItem = existingItemMap.get(item.id)

    if (existingItem) {
      // Update existing item (only item name and description from Square)
      const updates: Partial<Pick<ExistingInventoryItem, 'item_name' | 'notes'>> = {}

      if (item.item_data?.name && item.item_data.name !== existingItem.item_name) {
        updates.item_name = item.item_data.name
        updates.notes = (existingItem.notes || '') + ` [Square update: ${new Date().toISOString()}]`
      }

      if (Object.keys(updates).length > 0) {
        const { error: updateError } = await supabase
          .from('inventory_items')
          .update(updates)
          .eq('id', existingItem.id)
          .eq('tenant_id', tenantId)

        if (!updateError) {
          updatedItems++
          console.log(`✨ Updated item: ${item.item_data?.name}`)
        }
      }
    } else {
      // Create new inventory item with intelligent defaults
      const categoryObj = categories.find((cat) => cat.id === item.item_data?.category_id)
      const supplierId = mapItemToSupplier(item, categoryObj, suppliers)
      const defaults = generateInventoryDefaults(item, categoryObj)

      const newInventoryItem = {
        tenant_id: tenantId,
        square_item_id: item.id,
        item_name: item.item_data?.name || 'Unknown Item',
        current_stock: defaults.current_stock,
        minimum_threshold: defaults.minimum_threshold,
        reorder_point: defaults.reorder_point,
        unit_cost: 0, // Default to 0, will be enriched later
        unit_type: defaults.unit_type,
        is_ingredient: defaults.is_ingredient,
        supplier_id: supplierId,
        location: defaults.location,
        notes: `Auto-created from Square webhook - Category: ${categoryObj?.category_data?.name || 'Unknown'}`
      }

      const { error: insertError } = await supabase
        .from('inventory_items')
        .insert([newInventoryItem])

      if (!insertError) {
        newItems++
        console.log(`🆕 Created new item: ${item.item_data?.name}`)
      }
    }
  }

  return { newItems, updatedItems, categories: categories.length }
}

// Helper functions (reused from other sync tools)
function mapItemToSupplier(
  item: CatalogObject & { item_data: CatalogItemData },
  category: (CatalogObject & { category_data: CatalogCategoryData }) | undefined,
  suppliers: SupplierRecord[]
) {
  const itemName = item.item_data?.name?.toLowerCase() || ''
  const categoryName = category?.category_data?.name?.toLowerCase() || ''

  const patterns = {
    'coffee': 'Premium Coffee Roasters',
    'dairy': 'Local Dairy Cooperative',
    'bakery': 'Denver Bakery Supply Co',
    'produce': 'Mountain Fresh Produce',
    'packaging': 'Eco-Friendly Packaging'
  }

  for (const [pattern, supplierName] of Object.entries(patterns)) {
    if (itemName.includes(pattern) || categoryName.includes(pattern)) {
      const supplier = suppliers.find(s => s.name === supplierName)
      if (supplier) return supplier.id
    }
  }

  return suppliers.length > 0 ? suppliers[0].id : null
}

function generateInventoryDefaults(
  item: CatalogObject & { item_data: CatalogItemData },
  category: (CatalogObject & { category_data: CatalogCategoryData }) | undefined
): InventoryDefaults {
  const itemName = item.item_data?.name?.toLowerCase() || ''
  const categoryName = category?.category_data?.name?.toLowerCase() || ''

  let defaultStock = 10
  let minThreshold = 3
  let reorderPoint = 6
  let unitType: 'each' | 'lb' | 'oz' | 'gallon' | 'liter' | 'ml' = 'each'
  let location = 'main'
  let isIngredient = true

  // Apply intelligent defaults based on item patterns
  if (itemName.includes('coffee') || itemName.includes('bean') || categoryName.includes('coffee')) {
    defaultStock = 25
    minThreshold = 5
    reorderPoint = 10
    unitType = 'lb'
    location = 'Coffee Storage'
  } else if (itemName.includes('milk') || categoryName.includes('dairy')) {
    defaultStock = 20
    minThreshold = 5
    reorderPoint = 10
    unitType = 'gallon'
    location = 'Refrigerator'
  } else if (itemName.includes('muffin') || itemName.includes('cookie') || categoryName.includes('bakery')) {
    defaultStock = 24
    minThreshold = 6
    reorderPoint = 12
    location = 'Display Case'
    isIngredient = false
  } else if (itemName.includes('cup')) {
    defaultStock = 500
    minThreshold = 100
    reorderPoint = 200
    location = 'Storage Room'
    isIngredient = false
  }

  return {
    current_stock: defaultStock,
    minimum_threshold: minThreshold,
    reorder_point: reorderPoint,
    unit_type: unitType,
    location: location,
    is_ingredient: isIngredient
  }
}


/**
 * Fetch catalog changes since the tenant's last successful sync, update
 * inventory items, then refresh the Square menu mirror (MOK-151). A failed
 * menu mirror refresh is logged and doesn't fail the job.
 */
export async function runCatalogSync(tenantId: string, config: SquareConfig) {
  const lastSync = await getLastCatalogSync(tenantId)
  const catalogData = await fetchCatalogChanges(config, lastSync || undefined)
  const syncResult = await syncCatalogChanges(tenantId, catalogData)

  let menuSync: { ok: boolean; warnings?: number; error?: string }
  try {
    const { syncMenusFromSquare } = await import('@/lib/square/menu-sync')
    const menuSyncResult = await syncMenusFromSquare(createServiceClient(), tenantId)
    menuSync = { ok: true, warnings: menuSyncResult.warnings.length }
  } catch (menuSyncError) {
    const message = menuSyncError instanceof Error ? menuSyncError.message : String(menuSyncError)
    console.error(`[square-webhook] menu-sync failed for tenant=${tenantId} (non-fatal): ${message}`)
    menuSync = { ok: false, error: message }
  }

  return { ...syncResult, menuSync }
}
