/**
 * Square sales sync — pulls Square POS orders and reconciles them against inventory
 * (auto-decrementing stock for eligible items, recording sales transactions + movements).
 *
 * MOK-172: extracted from src/app/api/admin/inventory/sales-sync/route.ts so the same logic can
 * run from (a) the manual admin route, (b) the manual invoice-confirm route, and (c) the
 * scheduled /api/cron/sales-sync job — without a Deno→Node HTTP callback.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { getTenantSquareConfig } from '@/lib/square/config'
import type { SquareConfig } from '@/lib/square/types'
import {
  extractModifiers,
  loadRecipeData,
  resolveSaleLine,
  type RecipeData,
} from '@/lib/cogs/recipe-resolver'
import { buildDepletionMovements } from '@/lib/cogs/depletion'

type ImpactType = 'auto' | 'manual' | 'ignored' | 'recipe'

interface InventoryRow {
  id: string
  square_item_id: string
  square_variation_id?: string | null
  item_name: string
  current_stock: number
  pack_size?: number | null
  item_type: 'ingredient' | 'prepackaged' | 'prepared' | 'supply'
  auto_decrement: boolean
}

export interface SyncMetrics {
  ordersProcessed: number
  autoDecrements: number
  manualPending: number
  ignoredLines: number
  /** Sale lines deducted through an approved recipe (MOK-179). */
  recipeLines: number
  /** Sale lines for a known sellable that has no approved recipe yet. */
  noRecipeLines: number
  /** Ingredient stock movements written for recipe lines. */
  ingredientDepletions: number
  itemSummaries: Array<{
    name: string
    quantity: number
    impact: ImpactType
  }>
  lastOrderedAt?: string
  nextCursor?: string | null
}

export interface RunSalesSyncOptions {
  dryRun?: boolean
  /** User id to attribute the sync run to (null for automated/cron runs). */
  adminId?: string | null
  /**
   * Absolute epoch-ms deadline (MOK-186). The order loop stops processing once it is passed and
   * finalizes what it already has, so a large backlog drains across runs instead of hitting the
   * Vercel 504 timeout. When the cron sweeps many tenants they share one deadline. Omit = no limit.
   */
  deadlineMs?: number
  /** Max Square orders to pull + process in one run (MOK-186). Default 1000. */
  maxOrders?: number
}

export type RunSalesSyncResult =
  | { ok: true; runId: string; metrics: SyncMetrics }
  | { ok: false; skipped: 'not_configured' | 'location_owned_by_other_tenant' }
  | { ok: false; error: string }

const SQUARE_VERSION = '2024-12-18'

/**
 * The Square-orders lookback floor for a run (MOK-186).
 * - With a prior successful watermark, resume 60s before it (a small overlap that the
 *   square_order_id dedup skips) so no order is missed at the boundary.
 * - With NO prior run, start at the beginning of *today* (UTC) instead of pulling all history:
 *   replaying months of past orders both times out the function and retroactively over-decrements
 *   current inventory. Sync tracks sales forward from when it is first enabled ("forward-only").
 */
export function computeSyncSince(lastSyncedAt: string | null | undefined, now: Date): string {
  if (lastSyncedAt) {
    return new Date(new Date(lastSyncedAt).getTime() - 60 * 1000).toISOString()
  }
  const startOfToday = new Date(now)
  startOfToday.setUTCHours(0, 0, 0, 0)
  return startOfToday.toISOString()
}

async function getLastSuccessfulRun(supabase: SupabaseClient, tenantId: string) {
  const { data } = await supabase
    .from('inventory_sales_sync_runs')
    .select('id, square_cursor, last_synced_at')
    .eq('tenant_id', tenantId)
    .eq('status', 'success')
    .order('finished_at', { ascending: false })
    .limit(1)

  return data?.[0] ?? null
}

async function createSyncRun(
  supabase: SupabaseClient,
  tenantId: string,
  adminId: string | null
) {
  const { data, error } = await supabase
    .from('inventory_sales_sync_runs')
    .insert([{
      tenant_id: tenantId,
      status: 'pending',
      created_by: adminId
    }])
    .select()
    .single()

  if (error || !data) {
    throw new Error(`Failed to create sync run: ${error?.message ?? 'Unknown error'}`)
  }

  return data
}

type SyncRunUpdate = {
  status?: 'success' | 'error' | 'pending'
  square_cursor?: string | null
  last_synced_at?: string | null
  orders_processed?: number
  auto_decrements?: number
  manual_pending?: number
  finished_at?: string
  error_message?: string
}

async function updateSyncRun(
  supabase: SupabaseClient,
  tenantId: string,
  runId: string,
  updates: SyncRunUpdate
) {
  const { error } = await supabase
    .from('inventory_sales_sync_runs')
    .update({
      ...updates,
      finished_at: updates.finished_at ?? new Date().toISOString()
    })
    .eq('tenant_id', tenantId)
    .eq('id', runId)

  if (error) {
    throw new Error(`Failed to update sync run: ${error.message}`)
  }
}

/**
 * Inventory rows a Square sale line can decrement, keyed by the Square id on the sale line.
 * Sale lines carry the VARIATION id, so rows linked with square_variation_id match first
 * (MOK-255). Rows not linked yet fall back to the legacy square_item_id. The single row
 * (pack_size 1) wins over its pack sibling: Square sells individuals.
 */
export async function fetchInventoryMap(supabase: SupabaseClient, tenantId: string) {
  const { data, error } = await supabase
    .from('inventory_items')
    .select('id, square_item_id, square_variation_id, item_name, current_stock, pack_size, item_type, auto_decrement')
    .eq('tenant_id', tenantId)
    .is('deleted_at', null)

  if (error) {
    throw new Error(`Failed to load inventory items: ${error.message}`)
  }

  const map = new Map<string, InventoryRow>()
  const consider = (key: string | null | undefined, candidate: InventoryRow) => {
    if (!key) return
    const existing = map.get(key)
    if (!existing) {
      map.set(key, candidate)
      return
    }
    const existingPackSize = Number(existing.pack_size) || 1
    const candidatePackSize = Number(candidate.pack_size) || 1
    if (candidatePackSize === 1 && existingPackSize !== 1) {
      map.set(key, candidate)
    }
  }

  const rows = (data || []) as InventoryRow[]
  for (const item of rows) consider(item.square_variation_id, item)
  for (const item of rows) {
    if (item.square_variation_id) continue
    if (item.square_item_id && !map.has(item.square_item_id)) consider(item.square_item_id, item)
  }
  return map
}

function mapImpactType(item?: InventoryRow | null): { impactType: ImpactType; reason?: string } {
  if (!item) {
    return { impactType: 'ignored', reason: 'No matching inventory item' }
  }

  if (item.item_type === 'prepared' || (!item.auto_decrement && item.item_type === 'ingredient')) {
    return { impactType: 'manual', reason: 'Prepared item requires manual ingredient deduction' }
  }

  if (item.auto_decrement || item.item_type === 'prepackaged' || item.item_type === 'supply') {
    return { impactType: 'auto' }
  }

  return { impactType: 'ignored', reason: 'Item not eligible for automatic decrement' }
}

type SquareOrderMoney = {
  amount?: number
  currency?: string
}

type SquareOrderTender = {
  amount_money?: SquareOrderMoney
  type?: string
}

type SquareOrderLineItem = {
  catalog_object_id?: string | null
  variation_id?: string | null
  uid?: string | null
  name?: string
  quantity?: string
  modifiers?: Array<{
    uid?: string | null
    catalog_object_id?: string | null
    name?: string
    quantity?: string
    base_price_money?: SquareOrderMoney
    total_price_money?: SquareOrderMoney
  }>
  unit_price?: {
    measurement_unit?: {
      type?: string
    }
  }
  base_price_money?: SquareOrderMoney
  gross_sales_money?: SquareOrderMoney
  total_tax_money?: SquareOrderMoney
}

export type SquareOrder = {
  id: string
  location_id?: string
  order_number?: string
  tenders?: SquareOrderTender[]
  customer_id?: string | null
  customer_details?: { nickname?: string } | null
  created_at?: string
  line_items?: SquareOrderLineItem[]
}

type SquareOrdersResponse = {
  orders: SquareOrder[]
  cursor?: string | null
}

async function fetchSquareOrders(
  config: SquareConfig,
  since?: string | null,
  maxOrders = Infinity
): Promise<SquareOrdersResponse> {
  const baseUrl = config.environment === 'production'
    ? 'https://connect.squareup.com'
    : 'https://connect.squareupsandbox.com'

  const orders: SquareOrder[] = []
  let cursor: string | undefined
  let nextCursor: string | null | undefined

  do {
    const body: {
      location_ids: string[]
      query: Record<string, unknown>
      cursor?: string
    } = {
      location_ids: [config.locationId],
      query: {
        sort: { sort_field: 'CREATED_AT', sort_order: 'ASC' }
      }
    }

    if (!cursor && since) {
      body.query.filter = {
        date_time_filter: {
          created_at: {
            start_at: since
          }
        }
      }
    }

    if (cursor) {
      body.cursor = cursor
    }

    const response = await fetch(`${baseUrl}/v2/orders/search`, {
      method: 'POST',
      headers: {
        'Square-Version': SQUARE_VERSION,
        'Authorization': `Bearer ${config.accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Square orders search failed: ${response.status} ${errorText}`)
    }

    const payload = await response.json()
    if (Array.isArray(payload.orders)) {
      orders.push(...(payload.orders as SquareOrder[]))
    }

    cursor = payload.cursor
    nextCursor = payload.cursor ?? nextCursor
  } while (cursor && orders.length < maxOrders)

  // Cap the batch so a single run stays bounded (MOK-186). Orders are ASC, so we keep the oldest
  // unsynced ones and the watermark advances cleanly for the next run to continue where we left off.
  return { orders: orders.slice(0, maxOrders), cursor: nextCursor ?? null }
}

export async function insertSalesTransaction(
  supabase: SupabaseClient,
  tenantId: string,
  order: SquareOrder,
  syncRunId: string,
  dryRun: boolean
) {
  if (!order?.id) return null

  const squareOrderId = order.id

  // sales_transactions.square_order_id carries a GLOBAL unique constraint that predates
  // multi-tenancy, so an order already recorded under ANY tenant must be treated as
  // already-synced. Square order ids are globally unique, so a row under a *different* tenant
  // means two tenants resolve to the same Square account (a credential misconfiguration) —
  // recording it again would double-count the sale and its inventory decrement, so we skip it
  // either way. Checking tenant-scoped here (the old behavior) missed cross-tenant rows, and the
  // insert below then threw 23505 and aborted the whole sync run (MOK-185). Check globally.
  const existing = await supabase
    .from('sales_transactions')
    .select('id, tenant_id')
    .eq('square_order_id', squareOrderId)
    .maybeSingle()

  if (existing.error) {
    throw new Error(`Failed checking existing transaction: ${existing.error.message}`)
  }

  if (existing.data) {
    if (existing.data.tenant_id !== tenantId) {
      console.warn(
        `Sales sync: Square order ${squareOrderId} is already recorded under tenant ` +
          `${existing.data.tenant_id}; skipping for tenant ${tenantId} (likely shared Square credentials).`
      )
    }
    return { id: existing.data.id, wasInserted: false }
  }

  const lineTender = order.tenders?.[0]
  const customerName = order.customer_id || order.customer_details?.nickname || null

  if (dryRun) {
    return { id: squareOrderId, wasInserted: true, dryRunId: squareOrderId }
  }

  const { data, error } = await supabase
    .from('sales_transactions')
    .insert([{
      tenant_id: tenantId,
      square_order_id: squareOrderId,
      location_id: order.location_id,
      order_number: order.order_number,
      tender_total_money: lineTender?.amount_money?.amount
        ? Number(lineTender.amount_money.amount) / 100
        : null,
      tender_currency: lineTender?.amount_money?.currency,
      tender_type: lineTender?.type,
      customer_name: customerName,
      ordered_at: order.created_at,
      sync_run_id: syncRunId,
      raw_payload: order
    }])
    .select()
    .single()

  if (error) {
    // A concurrent run may have inserted the same order between the check above and here. The
    // global unique constraint (Postgres 23505) means it is already recorded — skip rather than
    // aborting the entire sync (MOK-185).
    if ((error as { code?: string }).code === '23505') {
      return { id: squareOrderId, wasInserted: false }
    }
    throw new Error(`Failed to insert sales transaction: ${error.message}`)
  }

  if (!data) {
    throw new Error('Failed to insert sales transaction: no row returned')
  }

  return { id: data.id, wasInserted: true }
}

function parseQuantity(quantity: string | number | undefined): number {
  if (!quantity) return 0
  const parsed = typeof quantity === 'string' ? parseFloat(quantity) : Number(quantity)
  if (Number.isNaN(parsed)) return 0
  return parsed
}

async function insertTransactionItems(
  supabase: SupabaseClient,
  tenantId: string,
  transactionId: string,
  items: Array<{
    inventory_item_id?: string | null
    square_catalog_object_id: string
    name: string
    quantity: number
    impact_type: ImpactType
    impact_reason?: string
    unit?: string
    metadata?: Record<string, unknown>
  }>,
  dryRun: boolean
) {
  if (items.length === 0 || dryRun) {
    return [] as Array<{ id: string }>
  }

  const payload = items.map(item => ({
    tenant_id: tenantId,
    transaction_id: transactionId,
    inventory_item_id: item.inventory_item_id ?? null,
    square_catalog_object_id: item.square_catalog_object_id,
    name: item.name,
    quantity: item.quantity,
    impact_type: item.impact_type,
    impact_reason: item.impact_reason,
    unit: item.unit,
    metadata: item.metadata ?? null
  }))

  const { data, error } = await supabase
    .from('sales_transaction_items')
    .insert(payload)
    .select('id')

  if (error) {
    throw new Error(`Failed to insert transaction items: ${error.message}`)
  }
  // PostgREST returns inserted rows in payload order.
  return (data ?? []) as Array<{ id: string }>
}

async function applyAutoDecrements(
  supabase: SupabaseClient,
  tenantId: string,
  autoItems: Array<{
    inventory: InventoryRow
    quantity: number
    orderId: string
    lineName: string
    occurredAt?: string
  }>,
  dryRun: boolean
) {
  if (autoItems.length === 0 || dryRun) return

  const stockMovements = []

  for (const autoItem of autoItems) {
    const quantityDelta = Math.round(autoItem.quantity)
    if (quantityDelta <= 0) continue

    const previousStock = autoItem.inventory.current_stock ?? 0
    const newStock = Math.max(0, previousStock - quantityDelta)

    const { error } = await supabase
      .from('inventory_items')
      .update({
        current_stock: newStock,
        updated_at: new Date().toISOString()
      })
      .eq('tenant_id', tenantId)
      .eq('id', autoItem.inventory.id)

    if (error) {
      throw new Error(`Failed to decrement inventory for ${autoItem.inventory.item_name}: ${error.message}`)
    }

    autoItem.inventory.current_stock = newStock

    stockMovements.push({
      tenant_id: tenantId,
      inventory_item_id: autoItem.inventory.id,
      movement_type: 'sale',
      quantity_change: -quantityDelta,
      previous_stock: previousStock,
      new_stock: newStock,
      reference_id: autoItem.orderId,
      notes: `Square sale sync: ${autoItem.lineName}`,
      ...(autoItem.occurredAt ? { created_at: autoItem.occurredAt } : {}),
    })
  }

  if (stockMovements.length > 0) {
    const { error } = await supabase
      .from('stock_movements')
      .insert(stockMovements)

    if (error) {
      throw new Error(`Failed to log stock movements: ${error.message}`)
    }
  }
}

function emptyMetrics(): SyncMetrics {
  return {
    ordersProcessed: 0,
    autoDecrements: 0,
    manualPending: 0,
    ignoredLines: 0,
    recipeLines: 0,
    noRecipeLines: 0,
    ingredientDepletions: 0,
    itemSummaries: [],
  }
}

/**
 * Record a batch of Square orders for one tenant and apply their stock effects:
 * - prepackaged / supply items linked to the sold variation go down by the quantity sold;
 * - prepared items with an approved recipe deduct each ingredient (MOK-179), one stock
 *   movement per ingredient per sale line, idempotent on the sale line;
 * - known sellables without an approved recipe are recorded and flagged (no_recipe).
 * Exported so tests can drive it with fixture orders.
 */
export async function processSalesOrders(
  supabase: SupabaseClient,
  tenantId: string,
  orders: SquareOrder[],
  opts: { syncRunId: string; sinceTimestamp?: string | null; dryRun?: boolean; deadlineMs?: number; actorId?: string | null },
): Promise<{ metrics: SyncMetrics; latestOrderedAt?: string }> {
  const dryRun = Boolean(opts.dryRun)
  const sinceTimestamp = opts.sinceTimestamp ?? null
  const inventoryMap = await fetchInventoryMap(supabase, tenantId)
  const recipeData: RecipeData = await loadRecipeData(supabase, tenantId)
  const metrics = emptyMetrics()

  const autoItemsForAdjustment: Array<{
    inventory: InventoryRow
    quantity: number
    orderId: string
    lineName: string
    occurredAt?: string
  }> = []

  let latestOrderedAt: string | undefined

  for (const order of orders) {
    if (opts.deadlineMs && Date.now() > opts.deadlineMs) {
      console.warn(
        `Sales sync: time budget reached for tenant ${tenantId} after ` +
          `${metrics.ordersProcessed} orders; persisting progress and resuming next run (MOK-186).`
      )
      break
    }

    const orderedAt = order.created_at
    if (sinceTimestamp && orderedAt && new Date(orderedAt) <= new Date(sinceTimestamp)) {
      continue
    }

    // The watermark moves past every order this run reads, recorded now or already recorded
    // (MOK-258). Advancing only on newly recorded orders left a run stuck re-reading the same
    // already-recorded batch forever, never reaching new orders.
    if (orderedAt && (!latestOrderedAt || new Date(orderedAt) > new Date(latestOrderedAt))) {
      latestOrderedAt = orderedAt
    }

    const transactionResult = await insertSalesTransaction(supabase, tenantId, order, opts.syncRunId, dryRun)

    if (!transactionResult) continue
    if (!transactionResult.wasInserted && !dryRun) {
      continue
    }

    metrics.ordersProcessed += 1

    const saleAt = orderedAt ? new Date(orderedAt) : new Date()
    const lineItemsPayload: Parameters<typeof insertTransactionItems>[3] = []
    const recipeResolutions: Array<ReturnType<typeof resolveSaleLine> | null> = []

    for (const [lineIndex, lineItem] of (order.line_items ?? []).entries()) {
      const rawCatalogId = lineItem.catalog_object_id || lineItem.variation_id || null
      const generatedCatalogId = rawCatalogId || lineItem.uid || `${order.id}-line-${lineIndex}`
      const quantity = parseQuantity(lineItem.quantity)
      const lineName = lineItem.name || 'Unnamed Item'
      const inventoryItem = rawCatalogId ? inventoryMap.get(rawCatalogId) : undefined
      const modifiersMeta = (lineItem.modifiers ?? []).map(mod => ({
        uid: mod.uid ?? null,
        catalog_object_id: mod.catalog_object_id ?? null,
        name: mod.name,
        quantity: mod.quantity,
        base_price_money: mod.base_price_money,
        total_price_money: mod.total_price_money
      }))

      let { impactType, reason } = mapImpactType(inventoryItem)
      let resolution: ReturnType<typeof resolveSaleLine> | null = null
      let noRecipe = false

      // Lines sold as a stocked item decrement that item. Everything else goes through recipes.
      if (impactType !== 'auto' && rawCatalogId && quantity > 0) {
        const resolved = resolveSaleLine(recipeData, {
          sellableKey: lineItem.variation_id || rawCatalogId,
          soldQty: quantity,
          modifiers: extractModifiers({ modifiers: modifiersMeta }),
          at: Number.isNaN(saleAt.getTime()) ? new Date() : saleAt,
        })
        if (resolved.hasRecipe || resolved.modifiersWithRecipe > 0) {
          impactType = 'recipe'
          reason = undefined
          resolution = resolved
        } else if (resolved.sellable) {
          noRecipe = true
          if (impactType === 'ignored') reason = 'No approved recipe'
        }
      }

      if (impactType === 'auto' && inventoryItem) {
        metrics.autoDecrements += quantity
        autoItemsForAdjustment.push({ inventory: inventoryItem, quantity, orderId: order.id, lineName, occurredAt: orderedAt })
      } else if (impactType === 'recipe') {
        metrics.recipeLines += quantity
      } else if (impactType === 'manual') {
        metrics.manualPending += quantity
      } else {
        metrics.ignoredLines += quantity
      }
      if (noRecipe) metrics.noRecipeLines += quantity

      metrics.itemSummaries.push({ name: lineName, quantity, impact: impactType })
      recipeResolutions.push(resolution)

      lineItemsPayload.push({
        inventory_item_id: inventoryItem?.id ?? null,
        square_catalog_object_id: generatedCatalogId,
        name: lineName,
        quantity,
        impact_type: impactType,
        impact_reason: reason ?? (rawCatalogId ? undefined : 'No catalog object id'),
        unit: lineItem.unit_price?.measurement_unit?.type,
        metadata: {
          original_catalog_object_id: rawCatalogId,
          variation_id: lineItem.variation_id,
          uid: lineItem.uid,
          modifiers: modifiersMeta,
          base_price_money: lineItem.base_price_money,
          gross_sales_money: lineItem.gross_sales_money,
          total_tax_money: lineItem.total_tax_money,
          ...(noRecipe ? { no_recipe: true } : {}),
          ...(resolution?.sellable ? { cogs_sellable_id: resolution.sellable.id } : {}),
        }
      })
    }

    const inserted = await insertTransactionItems(supabase, tenantId, transactionResult.id, lineItemsPayload, dryRun)

    const lineMovements = recipeResolutions.flatMap((resolution, index) => {
      if (!resolution) return []
      const saleLineId = dryRun ? `dry-run-${order.id}-${index}` : inserted[index]?.id
      if (!saleLineId) return []
      return buildDepletionMovements(recipeData, resolution.ingredients, {
        salesTransactionItemId: saleLineId,
        orderId: order.id,
        lineName: lineItemsPayload[index].name,
        occurredAt: orderedAt,
      })
    })

    if (lineMovements.length > 0) {
      if (dryRun) {
        metrics.ingredientDepletions += lineMovements.length
      } else {
        const { data: applied, error } = await supabase.rpc('apply_sale_depletions', {
          p_tenant_id: tenantId,
          p_movements: lineMovements,
        })
        if (error) {
          throw new Error(`Failed to apply recipe depletions for order ${order.id}: ${error.message}`)
        }
        const appliedCount = Number(applied ?? 0)
        metrics.ingredientDepletions += appliedCount
        console.info(JSON.stringify({
          tag: 'audit',
          action: 'inventory.recipe_depletion',
          tenant_id: tenantId,
          actor_id: opts.actorId ?? null,
          source: opts.actorId ? 'manual' : 'scheduled',
          sync_run_id: opts.syncRunId,
          square_order_id: order.id,
          sales_transaction_id: transactionResult.id,
          movements_requested: lineMovements.length,
          movements_applied: appliedCount,
        }))
      }
    }
  }

  await applyAutoDecrements(supabase, tenantId, autoItemsForAdjustment, dryRun)

  metrics.lastOrderedAt = latestOrderedAt
  return { metrics, latestOrderedAt }
}

/**
 * True when another active tenant has claimed this Square location (tenants.square_location_id)
 * and this tenant has not. A tenant that claims the location itself always syncs it.
 */
export async function locationOwnedByAnotherTenant(
  supabase: SupabaseClient,
  tenantId: string,
  locationId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from('tenants')
    .select('id')
    .eq('square_location_id', locationId)
    .eq('is_active', true)
  if (error) throw new Error(`Failed to check Square location owner: ${error.message}`)
  const owners = (data ?? []).map(t => t.id as string)
  return owners.length > 0 && !owners.includes(tenantId)
}

/**
 * Run a Square sales sync for one tenant. Loads the tenant's Square config itself and returns a
 * structured result instead of an HTTP response, so it can be called from API routes, the
 * invoice-confirm flow, and the scheduled cron. Returns `{ ok: false, skipped: 'not_configured' }`
 * when the tenant has no Square credentials (so callers can treat it as a no-op).
 */
export async function runSalesSync(
  supabase: SupabaseClient,
  tenantId: string,
  opts: RunSalesSyncOptions = {},
): Promise<RunSalesSyncResult> {
  // Treat missing credentials (null config, a creds row with empty fields, or a load error) as a
  // no-op skip — the scheduled cron sweeps every tenant and most won't have Square configured, so
  // those must not surface as errors.
  let squareConfig: SquareConfig | null = null
  try {
    squareConfig = await getTenantSquareConfig(tenantId)
  } catch {
    squareConfig = null
  }
  if (!squareConfig || !squareConfig.accessToken || !squareConfig.locationId) {
    return { ok: false, skipped: 'not_configured' }
  }

  // A tenant must not sync a Square location another tenant owns (MOK-258). The default tenant
  // falls back to the deployment's env credentials (MOK-257); in production those belong to a
  // real cafe's tenant, so the default tenant was recording that cafe's orders under itself.
  if (await locationOwnedByAnotherTenant(supabase, tenantId, squareConfig.locationId)) {
    console.warn(
      `Sales sync: skipping tenant ${tenantId}; Square location ${squareConfig.locationId} ` +
        'belongs to another tenant (MOK-258).'
    )
    return { ok: false, skipped: 'location_owned_by_other_tenant' }
  }

  const dryRun = Boolean(opts.dryRun)
  let currentRunId: string | null = null

  try {
    const lastRun = await getLastSuccessfulRun(supabase, tenantId)
    const syncRun = await createSyncRun(supabase, tenantId, opts.adminId ?? null)
    currentRunId = syncRun.id

    const sinceTimestamp = computeSyncSince(lastRun?.last_synced_at ?? null, new Date())
    const maxOrders = opts.maxOrders ?? 1000

    const { orders, cursor } = await fetchSquareOrders(squareConfig, sinceTimestamp, maxOrders)
    const { metrics, latestOrderedAt } = await processSalesOrders(supabase, tenantId, orders, {
      syncRunId: syncRun.id,
      sinceTimestamp,
      dryRun,
      deadlineMs: opts.deadlineMs,
      actorId: opts.adminId ?? null,
    })
    metrics.nextCursor = cursor ?? null

    await updateSyncRun(supabase, tenantId, syncRun.id, {
      status: 'success',
      square_cursor: cursor ?? null,
      last_synced_at: latestOrderedAt ?? lastRun?.last_synced_at ?? sinceTimestamp,
      orders_processed: metrics.ordersProcessed,
      auto_decrements: Math.round(metrics.autoDecrements),
      manual_pending: Math.round(metrics.manualPending)
    })

    return { ok: true, runId: syncRun.id, metrics }
  } catch (error) {
    console.error('Sales sync error:', error)

    if (error instanceof Error) {
      // Attempt to mark the run as failed (only if it was created).
      if (currentRunId) {
        try {
          await updateSyncRun(supabase, tenantId, currentRunId, {
            status: 'error',
            error_message: error.message
          })
        } catch (updateError) {
          console.error('Failed to update sync run status:', updateError)
        }
      }
      return { ok: false, error: error.message }
    }

    return { ok: false, error: 'Unknown error occurred' }
  }
}
