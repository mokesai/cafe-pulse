import { NextRequest, NextResponse } from 'next/server'
import { requireAdminAuth, isAdminAuthSuccess } from '@/lib/admin/middleware'
import { createServiceClient } from '@/lib/supabase/server'
import { getCurrentTenantId } from '@/lib/tenant/context'
import { formatApiError, apiError, unexpectedError } from '@/lib/api/errors'
import { looksLikeSquareId } from '@/lib/square/inventory-links'

// MOK-170: a free-form package_label distinguishes multiple supplier products that share the
// same square_item_id + pack_size. Empty/whitespace collapses to NULL (the default packaging).
function normalizePackageLabel(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

// MOK-170: the (tenant, supplier, square_item_id, pack_size, package_label) unique index raises
// 23505 when a second packaging lacks a distinct label. Surface an actionable message instead of
// the raw Postgres duplicate-key error.
const DUPLICATE_PACKAGE_MESSAGE =
  'This supplier already has an item with the same Square item ID, pack size, and package label. ' +
  'Give this packaging a distinct Package Label to add it alongside the existing one.'

// MOK-171: package_cost (the entered pack/case price) is canonical for pack rows; unit_cost is the
// derived per-unit value used by stock/COGS math. Whichever the caller supplies, derive the other
// so the two stay consistent and the entered package cost never drifts from 4dp unit_cost rounding.
function resolveCosts(opts: {
  unit_cost?: unknown
  package_cost?: unknown
  packSize: unknown
  fallbackUnitCost?: number
}): { unit_cost: number; package_cost: number } {
  const packSize = Math.max(1, Number(opts.packSize) || 1)
  const round4 = (n: number) => Number((Number.isFinite(n) ? n : 0).toFixed(4))
  const hasPackage =
    opts.package_cost !== undefined && opts.package_cost !== null && opts.package_cost !== ''
  if (hasPackage) {
    const packageCost = Number(opts.package_cost) || 0
    return { package_cost: round4(packageCost), unit_cost: round4(packageCost / packSize) }
  }
  const unitCost = Number(opts.unit_cost ?? opts.fallbackUnitCost ?? 0) || 0
  return { unit_cost: round4(unitCost), package_cost: round4(unitCost * packSize) }
}

export async function GET(request: NextRequest) {
  try {
    // Verify admin authentication
    const authResult = await requireAdminAuth(request)
    if (!isAdminAuthSuccess(authResult)) {
      return authResult
    }
    console.log('Admin fetching inventory items...')

    const supabase = createServiceClient()
    const { searchParams } = new URL(request.url)
    const includeArchived = searchParams.get('includeArchived') === '1'
    // MOK-142: search and limit support — used by NoItemMatchForm's
    // "search all inventory items" autocomplete. Pre-MOK-142 these query
    // params were silently dropped, and the form read response.data
    // (undefined since the route returns `items`), so the search input
    // appeared to do nothing.
    const search = searchParams.get('search')?.trim() ?? ''
    const limitRaw = parseInt(searchParams.get('limit') ?? '0', 10)
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : null
    // MOK-144: re-match panel needs to surface pack-pair siblings of the
    // currently-matched row. Two query modes:
    //   ?square_item_id=…  → return all rows sharing that square_item_id
    //   ?siblings_of=<id>  → resolve the row's square_item_id then return its
    //                        pack-pair group (excluding the row itself)
    // Both ignore the search box; they're the "pinned siblings" payload the
    // form merges with typed-search results.
    const siblingsSquareItemId = searchParams.get('square_item_id')?.trim() ?? ''
    const siblingsOfId = searchParams.get('siblings_of')?.trim() ?? ''

    // Get tenant ID
    const tenantId = await getCurrentTenantId()

    // Resolve `siblings_of=<id>` → the row's square_item_id, so the form can
    // pass just the matched item id without a second round-trip.
    let resolvedSquareId = siblingsSquareItemId
    if (!resolvedSquareId && siblingsOfId) {
      const { data: anchorRow } = await supabase
        .from('inventory_items')
        .select('square_item_id')
        .eq('id', siblingsOfId)
        .eq('tenant_id', tenantId)
        .maybeSingle()
      resolvedSquareId = anchorRow?.square_item_id ?? ''
    }

    // Fetch inventory items with supplier information (excluding archived)
    let query = supabase
      .from('inventory_items')
      .select(`
        *,
        suppliers (
          id,
          name
        )
      `)
      .eq('tenant_id', tenantId)
      .order('item_name')

    if (!includeArchived) {
      query = query.is('deleted_at', null)
    }

    if (resolvedSquareId) {
      // Sibling-group lookup wins over the search box — the form uses this
      // path for the "pack-pair siblings" panel and applies search separately.
      query = query.eq('square_item_id', resolvedSquareId)
      if (siblingsOfId) {
        query = query.neq('id', siblingsOfId)
      }
    } else if (search.length > 0) {
      query = query.ilike('item_name', `%${search}%`)
    }

    if (limit) {
      query = query.limit(limit)
    }

    const { data: inventoryItems, error } = await query

    if (error) {
      return formatApiError('fetch inventory items', error)
    }

    console.log('✅ Fetched', inventoryItems?.length || 0, 'inventory items')

    // Process the data to include supplier name
    const processedItems = inventoryItems?.map(item => ({
      ...item,
      supplier_name: item.suppliers?.name || null
    })) || []

    return NextResponse.json({
      success: true,
      items: processedItems,
      // MOK-142: alias under `data` for form callers (NoItemMatchForm)
      // reading `data.data ?? []`. Existing callers reading `items`
      // continue to work.
      data: processedItems,
      total: processedItems.length,
      message: 'Inventory items fetched successfully'
    })

  } catch (error) {
    return unexpectedError('fetch inventory items', error)
  }
}

// MOK-255: optional Square link chosen in the Admin UI picker. Returns undefined when the
// caller sent neither field (leave the link alone), the validated pair, or an error message.
function parseSquareLink(body: Record<string, unknown>):
  | undefined
  | { square_catalog_item_id: string | null; square_variation_id: string | null }
  | { error: string } {
  const { square_catalog_item_id: rawItem, square_variation_id: rawVariation } = body
  if (rawItem === undefined && rawVariation === undefined) return undefined
  const clean = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)
  const itemId = clean(rawItem)
  const variationId = clean(rawVariation)
  if ((itemId && !looksLikeSquareId(itemId)) || (variationId && !looksLikeSquareId(variationId))) {
    return { error: 'Square item and variation ids must be Square catalog ids.' }
  }
  if (variationId && !itemId) {
    return { error: 'A Square variation needs its Square item id too.' }
  }
  return { square_catalog_item_id: itemId, square_variation_id: variationId }
}

// MOK-179: optional container size (750 ml per bottle). Undefined = leave alone; both empty
// clears it; otherwise a positive amount and a unit.
const CONTENT_UNITS = ['lb', 'oz', 'gallon', 'liter', 'ml']
function parseContentSize(body: Record<string, unknown>):
  | undefined
  | { content_qty: number | null; content_unit: string | null }
  | { error: string } {
  const { content_qty: rawQty, content_unit: rawUnit } = body
  if (rawQty === undefined && rawUnit === undefined) return undefined
  const emptyQty = rawQty === null || rawQty === '' || rawQty === undefined
  const unit = typeof rawUnit === 'string' && rawUnit.trim() !== '' ? rawUnit.trim().toLowerCase() : null
  if (emptyQty && !unit) return { content_qty: null, content_unit: null }
  const qty = Number(rawQty)
  if (emptyQty || !Number.isFinite(qty) || qty <= 0) {
    return { error: 'Container size must be a number greater than zero.' }
  }
  if (!unit || !CONTENT_UNITS.includes(unit)) {
    return { error: 'Container size unit must be lb, oz, gallon, liter or ml.' }
  }
  return { content_qty: qty, content_unit: unit }
}

export async function POST(request: NextRequest) {
  try {
    // Verify admin authentication
    const authResult = await requireAdminAuth(request)
    if (!isAdminAuthSuccess(authResult)) {
      return authResult
    }
    const { userId } = authResult

    const body = await request.json()
    const { 
      square_item_id, 
      item_name, 
      current_stock, 
      minimum_threshold, 
      reorder_point, 
      unit_cost, 
      unit_type, 
      is_ingredient, 
      item_type,
      supplier_id, 
      location, 
      notes,
      pack_size,
      package_label,
      package_cost
    } = body

    const finalItemType = item_type || (is_ingredient ? 'ingredient' : 'prepackaged')
    const derivedIsIngredient = finalItemType === 'ingredient' || !!is_ingredient
    // Prepackaged and prepared items require a Square item ID (they're sold through Square).
    // Ingredients and supplies (cups, straws, lids, sleeves, etc.)
    // are managed internally and don't need a Square catalog entry.
    const requiresSquareId = finalItemType === 'prepackaged' || finalItemType === 'prepared'

    if (!item_name || current_stock === undefined) {
      return apiError('Item name and current stock are required to create an inventory item.')
    }

    if (requiresSquareId && !square_item_id) {
      return apiError(
        'A Square item ID is required for prepackaged and prepared items. ' +
        'Link this item to a Square catalog entry or change the item type.'
      )
    }

    const squareLink = parseSquareLink(body)
    if (squareLink && 'error' in squareLink) {
      return apiError(squareLink.error)
    }
    const contentSize = parseContentSize(body)
    if (contentSize && 'error' in contentSize) {
      return apiError(contentSize.error)
    }

    const finalSquareId =
      square_item_id && square_item_id.trim().length > 0
        ? square_item_id.trim()
        : `manual-${crypto.randomUUID()}`

    console.log('Creating new inventory item:', { square_item_id: finalSquareId, item_name, current_stock })

    const supabase = createServiceClient()
    const tenantId = await getCurrentTenantId()

    // MOK-171: keep package_cost (entered) and unit_cost (derived) consistent.
    const costs = resolveCosts({ unit_cost, package_cost, packSize: pack_size })

    // Insert new inventory item
    const { data: newItem, error } = await supabase
      .from('inventory_items')
      .insert({
        tenant_id: tenantId,
        square_item_id: finalSquareId,
        item_name,
        current_stock,
        minimum_threshold: minimum_threshold || 5,
        reorder_point: reorder_point || 10,
        unit_cost: costs.unit_cost,
        unit_type: unit_type || 'each',
        pack_size: pack_size || 1,
        package_cost: costs.package_cost,
        is_ingredient: derivedIsIngredient,
        item_type: finalItemType,
        supplier_id: supplier_id || null,
        location: location || 'main',
        notes: notes || null,
        package_label: normalizePackageLabel(package_label),
        ...(squareLink ?? {}),
        ...(contentSize ?? {}),
        last_restocked_at: new Date().toISOString()
      })
      .select()
      .single()

    if (error) {
      if (error.code === '23505') {
        return apiError(DUPLICATE_PACKAGE_MESSAGE, 409, 'DUPLICATE_PACKAGE')
      }
      return formatApiError('create inventory item', error)
    }

    // Create initial stock movement record
    const { error: movementError } = await supabase
      .from('stock_movements')
      .insert({
        tenant_id: tenantId,
        inventory_item_id: newItem.id,
        movement_type: 'adjustment',
        quantity_change: current_stock,
        previous_stock: 0,
        new_stock: current_stock,
        unit_cost: costs.unit_cost,
        notes: 'Initial stock entry',
        created_by: userId
      })

    if (movementError) {
      console.log('Warning: Could not create stock movement record:', movementError)
    }

    console.log('✅ Successfully created inventory item:', newItem.id)

    return NextResponse.json({
      success: true,
      item: newItem,
      message: 'Inventory item created successfully'
    })

  } catch (error) {
    return unexpectedError('create inventory item', error)
  }
}

export async function PUT(request: NextRequest) {
  try {
    // Verify admin authentication
    const authResult = await requireAdminAuth(request)
    if (!isAdminAuthSuccess(authResult)) {
      return authResult
    }

    const body = await request.json()
    const { 
      id,
      item_name, 
      minimum_threshold, 
      reorder_point, 
      unit_cost, 
      unit_type, 
      is_ingredient, 
      item_type,
      square_item_id,
      auto_decrement,
      supplier_id, 
      location, 
      notes,
      pack_size,
      package_label,
      package_cost,
      apply_square_link_to_pack_pair
    } = body

    if (!id) {
      return apiError('Inventory item ID is required to update an item.')
    }

    const supabase = createServiceClient()
    const tenantId = await getCurrentTenantId()

    const squareLink = parseSquareLink(body)
    if (squareLink && 'error' in squareLink) {
      return apiError(squareLink.error)
    }
    const contentSize = parseContentSize(body)
    if (contentSize && 'error' in contentSize) {
      return apiError(contentSize.error)
    }

    // Load current values for change tracking (unit_cost, pack_size). Scoped to the
    // caller's tenant: another tenant's row id is "not found" (MOK-255).
    const { data: existing, error: existingError } = await supabase
      .from('inventory_items')
      .select('unit_cost, pack_size, square_item_id')
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .maybeSingle()

    if (existingError || !existing) {
      return apiError(
        'Inventory item not found. It may have been deleted — refresh and try again.',
        404,
        'NOT_FOUND'
      )
    }

    console.log('Updating inventory item:', id)

    // Build update object with only provided fields
    const updateData: Record<string, unknown> = {}
    if (item_name !== undefined) updateData.item_name = item_name
    if (minimum_threshold !== undefined) updateData.minimum_threshold = minimum_threshold
    if (reorder_point !== undefined) updateData.reorder_point = reorder_point
    if (pack_size !== undefined) updateData.pack_size = pack_size
    // MOK-171: when either cost is supplied, derive the other so package_cost (entered) and
    // unit_cost (per-unit) stay consistent. package_cost wins for pack rows; uses the new
    // pack size when it's being changed in the same request.
    if (unit_cost !== undefined || package_cost !== undefined) {
      const packSizeForCalc = pack_size !== undefined ? pack_size : existing.pack_size
      const costs = resolveCosts({
        unit_cost,
        package_cost,
        packSize: packSizeForCalc,
        fallbackUnitCost: Number(existing.unit_cost) || 0,
      })
      updateData.unit_cost = costs.unit_cost
      updateData.package_cost = costs.package_cost
    }
    if (unit_type !== undefined) updateData.unit_type = unit_type
    if (square_item_id !== undefined) {
      const trimmed = typeof square_item_id === 'string' ? square_item_id.trim() : ''
      updateData.square_item_id = trimmed || null
    }
    // MOK-255: a link chosen in the picker is saved as-is. A hand-typed Square id
    // with no link clears the old link so the next catalog sync links it again.
    if (squareLink) {
      Object.assign(updateData, squareLink)
    } else if (
      updateData.square_item_id !== undefined &&
      updateData.square_item_id !== existing.square_item_id
    ) {
      updateData.square_catalog_item_id = null
      updateData.square_variation_id = null
    }
    if (is_ingredient !== undefined) updateData.is_ingredient = is_ingredient
    if (item_type !== undefined) updateData.item_type = item_type
    if (auto_decrement !== undefined) updateData.auto_decrement = auto_decrement
    if (supplier_id !== undefined) updateData.supplier_id = supplier_id || null
    if (location !== undefined) updateData.location = location
    if (notes !== undefined) updateData.notes = notes || null
    if (package_label !== undefined) updateData.package_label = normalizePackageLabel(package_label)
    if (contentSize) Object.assign(updateData, contentSize)

    // Update inventory item
    const { data: updatedItem, error } = await supabase
      .from('inventory_items')
      .update(updateData)
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select()
      .single()

    if (error) {
      if (error.code === '23505') {
        return apiError(DUPLICATE_PACKAGE_MESSAGE, 409, 'DUPLICATE_PACKAGE')
      }
      return formatApiError('update inventory item', error)
    }

    // Cost history: log when the (derived) unit_cost changes — covers edits made via either the
    // unit cost or the package cost field (MOK-171).
    const newUnitCost = updateData.unit_cost as number | undefined
    if (newUnitCost !== undefined && Number(existing.unit_cost) !== Number(newUnitCost)) {
      const packSize = Number(updatedItem.pack_size) || 1
      await supabase
        .from('inventory_item_cost_history')
        .insert({
          tenant_id: tenantId,
          inventory_item_id: id,
          previous_unit_cost: existing.unit_cost,
          new_unit_cost: newUnitCost,
          pack_size: packSize,
          source: 'manual_edit',
          source_ref: null,
          notes: 'Inventory edit',
          changed_by: authResult.userId
        })
    }

    // MOK-255: pack-pair rows share one Square product. When asked, give the row's
    // pack-pair siblings (same tenant, same previous square_item_id) the same link,
    // so the pair stays together.
    let packPairRowsUpdated = 0
    if (squareLink && apply_square_link_to_pack_pair === true && existing.square_item_id) {
      const siblingUpdate: Record<string, unknown> = { ...squareLink }
      if (updateData.square_item_id) siblingUpdate.square_item_id = updateData.square_item_id
      const { data: siblings, error: siblingError } = await supabase
        .from('inventory_items')
        .update(siblingUpdate)
        .eq('tenant_id', tenantId)
        .eq('square_item_id', existing.square_item_id)
        .neq('id', id)
        .select('id')
      if (siblingError) {
        if (siblingError.code === '23505') {
          return apiError(DUPLICATE_PACKAGE_MESSAGE, 409, 'DUPLICATE_PACKAGE')
        }
        return formatApiError('update pack-pair rows', siblingError)
      }
      packPairRowsUpdated = siblings?.length ?? 0
    }

    if (squareLink) {
      console.log(JSON.stringify({
        tag: 'audit',
        action: 'inventory.square_link.set',
        tenant_id: tenantId,
        actor_id: authResult.userId,
        inventory_item_id: id,
        square_catalog_item_id: squareLink.square_catalog_item_id,
        square_variation_id: squareLink.square_variation_id,
        pack_pair_rows_updated: packPairRowsUpdated,
      }))
    }

    console.log('✅ Successfully updated inventory item:', id)

    return NextResponse.json({
      success: true,
      item: updatedItem,
      packPairRowsUpdated,
      message: 'Inventory item updated successfully'
    })

  } catch (error) {
    return unexpectedError('update inventory item', error)
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const authResult = await requireAdminAuth(request)
    if (!isAdminAuthSuccess(authResult)) {
      return authResult
    }

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')

    if (!id) {
      return apiError('Inventory item ID is required to archive an item.')
    }

    const supabase = createServiceClient()
    const { data, error } = await supabase
      .from('inventory_items')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single()

    if (error) {
      return formatApiError('archive inventory item', error)
    }

    return NextResponse.json({
      success: true,
      item: data,
      message: 'Inventory item archived'
    })
  } catch (error) {
    return unexpectedError('archive inventory item', error)
  }
}
