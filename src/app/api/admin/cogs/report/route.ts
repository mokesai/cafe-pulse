import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { requireAdminAuth, isAdminAuthSuccess } from '@/lib/admin/middleware'
import { getCurrentTenantId } from '@/lib/tenant/context'
import {
  extractModifiers,
  extractSellableKey,
  loadRecipeData,
  resolveSaleLine,
  type RecipeData,
} from '@/lib/cogs/recipe-resolver'

function parseIso(value: string | null): Date | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date
}

function roundMoney(value: number) {
  return Math.round(value * 100) / 100
}

function parseBool(value: string | null, fallback: boolean) {
  if (value === null) return fallback
  const normalized = value.trim().toLowerCase()
  if (normalized === '1' || normalized === 'true' || normalized === 'yes') return true
  if (normalized === '0' || normalized === 'false' || normalized === 'no') return false
  return fallback
}

export async function GET(request: NextRequest) {
  const authResult = await requireAdminAuth(request)
  if (!isAdminAuthSuccess(authResult)) return authResult

  const url = new URL(request.url)
  const start = parseIso(url.searchParams.get('start_at'))
  const end = parseIso(url.searchParams.get('end_at'))
  const includeTheoretical = parseBool(url.searchParams.get('include_theoretical'), true)
  if (!start || !end) {
    return NextResponse.json({ error: 'start_at and end_at are required ISO dates' }, { status: 400 })
  }
  if (end <= start) {
    return NextResponse.json({ error: 'end_at must be after start_at' }, { status: 400 })
  }

  // Get tenant ID
  const tenantId = await getCurrentTenantId()

  const supabase = createServiceClient()

  const { data: priorPeriods, error: priorError } = await supabase
    .from('cogs_periods')
    .select('id, end_at')
    .eq('tenant_id', tenantId)
    .eq('status', 'closed')
    .lt('end_at', start.toISOString())
    .order('end_at', { ascending: false })
    .limit(1)

  if (priorError) {
    return NextResponse.json({ error: priorError.message }, { status: 500 })
  }

  const priorPeriodId = priorPeriods?.[0]?.id ?? null
  let beginInventoryValue = 0
  if (priorPeriodId) {
    const { data: report, error: reportError } = await supabase
      .from('cogs_reports')
      .select('end_inventory_value')
      .eq('tenant_id', tenantId)
      .eq('period_id', priorPeriodId)
      .maybeSingle()
    if (reportError) return NextResponse.json({ error: reportError.message }, { status: 500 })
    beginInventoryValue = roundMoney(Number(report?.end_inventory_value ?? 0))
  }

  const { data: inventoryItems, error: invError } = await supabase
    .from('inventory_items')
    .select('current_stock, unit_cost')
    .eq('tenant_id', tenantId)
    .is('deleted_at', null)

  if (invError) return NextResponse.json({ error: invError.message }, { status: 500 })

  const endInventoryValue = roundMoney((inventoryItems ?? []).reduce((sum, item) => {
    const qty = Number(item.current_stock ?? 0)
    const unitCost = Number(item.unit_cost ?? 0)
    return sum + qty * unitCost
  }, 0))

  const { data: invoices, error: invoiceError } = await supabase
    .from('invoices')
    .select('total_amount, invoice_date, confirmed_at, status')
    .eq('tenant_id', tenantId)
    .eq('status', 'confirmed')

  if (invoiceError) return NextResponse.json({ error: invoiceError.message }, { status: 500 })

  let purchasesValue = 0
  for (const inv of invoices ?? []) {
    const confirmedAt = inv.confirmed_at ? new Date(inv.confirmed_at) : null
    const invoiceDate = inv.invoice_date ? new Date(`${inv.invoice_date}T00:00:00.000Z`) : null
    const dateForRange = confirmedAt ?? invoiceDate
    if (!dateForRange || Number.isNaN(dateForRange.getTime())) continue
    if (dateForRange >= start && dateForRange <= end) {
      purchasesValue += Number(inv.total_amount ?? 0)
    }
  }
  purchasesValue = roundMoney(purchasesValue)

  const periodicCogsValue = roundMoney(beginInventoryValue + purchasesValue - endInventoryValue)

  if (!includeTheoretical) {
    return NextResponse.json({
      periodic: {
        beginInventoryValue,
        purchasesValue,
        endInventoryValue,
        periodicCogsValue
      },
      inputs: {
        invoices_method: 'confirmed_at_or_invoice_date',
        inventory_method: 'current_stock_live',
        begin_inventory_source: priorPeriodId ? 'prior_closed_period' : 'zero'
      }
    })
  }

  const startIso = start.toISOString()
  const endIso = end.toISOString()

  const { data: txs, error: txError } = await supabase
    .from('sales_transactions')
    .select('id, ordered_at')
    .eq('tenant_id', tenantId)
    .gte('ordered_at', startIso)
    .lte('ordered_at', endIso)

  if (txError) return NextResponse.json({ error: txError.message }, { status: 500 })

  const txIds = (txs ?? []).map(t => t.id)
  const orderedAtByTxId = new Map<string, string>()
  for (const t of txs ?? []) {
    orderedAtByTxId.set(t.id, t.ordered_at)
  }

  let theoreticalCogsValue = 0
  let salesLines = 0
  let mappedSalesLines = 0
  let salesLinesWithRecipe = 0
  let modifiersSeen = 0
  let mappedModifiers = 0
  let modifiersWithRecipe = 0
  let missingCostLines = 0
  let unitConversionIssues = 0
  let wasteCostValue = 0

  if (txIds.length > 0) {
    const items: Array<{
      transaction_id: string
      square_catalog_object_id: string
      name: string
      quantity: number
      metadata: unknown
    }> = []

    const chunkSize = 200
    for (let i = 0; i < txIds.length; i += chunkSize) {
      const chunk = txIds.slice(i, i + chunkSize)
      const { data: chunkItems, error: itemsError } = await supabase
        .from('sales_transaction_items')
        .select('transaction_id, square_catalog_object_id, name, quantity, metadata')
        .in('transaction_id', chunk)

      if (itemsError) return NextResponse.json({ error: itemsError.message }, { status: 500 })
      for (const row of chunkItems ?? []) {
        items.push(row as unknown as (typeof items)[number])
      }
    }

    salesLines = items.length

    let recipeData: RecipeData
    try {
      recipeData = await loadRecipeData(supabase, tenantId)
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : 'Failed to load recipes' }, { status: 500 })
    }

    for (const item of items) {
      const orderedAtIso = orderedAtByTxId.get(item.transaction_id) ?? null
      const at = orderedAtIso ? new Date(orderedAtIso) : null
      if (!at || Number.isNaN(at.getTime())) continue

      const soldQty = Number(item.quantity ?? 0)
      if (!Number.isFinite(soldQty) || soldQty <= 0) continue

      const resolved = resolveSaleLine(recipeData, {
        sellableKey: extractSellableKey(item),
        soldQty,
        modifiers: extractModifiers(item.metadata),
        at,
      })

      if (resolved.sellable) mappedSalesLines += 1
      if (resolved.hasRecipe) salesLinesWithRecipe += 1
      modifiersSeen += resolved.modifiersSeen
      mappedModifiers += resolved.mappedModifiers
      modifiersWithRecipe += resolved.modifiersWithRecipe
      missingCostLines += resolved.missingCostLines
      unitConversionIssues += resolved.unitConversionIssues
      for (const ing of resolved.ingredients) {
        theoreticalCogsValue += ing.quantity * ing.unit_cost
      }
    }

    theoreticalCogsValue = roundMoney(theoreticalCogsValue)

    const { data: wasteMoves, error: wasteError } = await supabase
      .from('stock_movements')
      .select('inventory_item_id, quantity_change, unit_cost, created_at, movement_type')
      .eq('tenant_id', tenantId)
      .eq('movement_type', 'waste')
      .gte('created_at', startIso)
      .lte('created_at', endIso)

    if (wasteError) return NextResponse.json({ error: wasteError.message }, { status: 500 })

    for (const move of wasteMoves ?? []) {
      const qty = Number(move.quantity_change ?? 0)
      if (!Number.isFinite(qty) || qty >= 0) continue
      const unitCost = move.unit_cost !== null && move.unit_cost !== undefined
        ? Number(move.unit_cost)
        : Number(recipeData.inventoryById.get(move.inventory_item_id)?.unit_cost ?? 0)
      wasteCostValue += Math.abs(qty) * unitCost
    }
    wasteCostValue = roundMoney(wasteCostValue)
  }

  const varianceValue = roundMoney(periodicCogsValue - theoreticalCogsValue)

  return NextResponse.json({
    periodic: {
      beginInventoryValue,
      purchasesValue,
      endInventoryValue,
      periodicCogsValue
    },
    theoretical: {
      theoreticalCogsValue,
      wasteCostValue,
      varianceValue,
      coverage: {
        salesLines,
        mappedSalesLines,
        salesLinesWithRecipe,
        modifiersSeen,
        mappedModifiers,
        modifiersWithRecipe,
        missingCostLines,
        unitConversionIssues
      }
    },
    inputs: {
      invoices_method: 'confirmed_at_or_invoice_date',
      inventory_method: 'current_stock_live',
      begin_inventory_source: priorPeriodId ? 'prior_closed_period' : 'zero'
    }
  })
}
