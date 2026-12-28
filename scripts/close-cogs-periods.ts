#!/usr/bin/env node

/**
 * MOK-82 (SIM-6): Create and close COGS periods for the simulated months
 *
 * Steps for each month:
 *   1. Create cogs_periods row (open)
 *   2. Snapshot beginning inventory valuations
 *   3. Compute purchases in the period (confirmed invoices)
 *   4. Snapshot ending inventory valuations
 *   5. Compute COGS = beginning + purchases - ending
 *   6. Insert cogs_reports row
 *   7. Close the period
 *   8. Populate ai_cogs_daily_summaries for each day
 *
 * Usage:
 *   SIMULATION_MODE=true npx tsx scripts/close-cogs-periods.ts --dry-run
 *   SIMULATION_MODE=true npx tsx scripts/close-cogs-periods.ts [--tenant bigcafe] [--start-date ..] [--end-date ..]
 *
 * Closes each calendar month that lies entirely inside the simulated range (default: the 90 days
 * up to yesterday); a partial month at either end is left alone. Refuses production.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { devServiceClient, resolveTenant, simRange, wholeMonthsIn } from './sim-script-env'

// ─── Safety Gate ────────────────────────────────────────────────────
if (process.env.SIMULATION_MODE !== 'true') {
  console.error('❌ SIMULATION_MODE must be set to "true"')
  process.exit(1)
}

const args = process.argv.slice(2)
const supabase = devServiceClient(args)
const DRY_RUN = args.includes('--dry-run')
let TENANT_ID = ''

// ─── Period Definitions ─────────────────────────────────────────────
interface PeriodDef {
  label: string
  startAt: string
  endAt: string
  daysInPeriod: number
}

let PERIODS: PeriodDef[] = []

// ─── Helpers ────────────────────────────────────────────────────────

/**
 * Reconstruct inventory at a point in time by reversing stock movements.
 *
 * @param mode
 *   - 'before': state just BEFORE `asOf` (reverses movements >= asOf)
 *   - 'at':     state at END of `asOf` (reverses movements > asOf)
 */
async function getInventorySnapshotAtDate(
  db: SupabaseClient,
  tenantId: string,
  asOf: string,
  mode: 'before' | 'at'
): Promise<Array<{ id: string; currentStock: number; unitCost: number }>> {
  const { data: items, error: itemsErr } = await db
    .from('inventory_items')
    .select('id, current_stock, unit_cost')
    .eq('tenant_id', tenantId)
    .is('deleted_at', null)

  if (itemsErr) throw new Error(`Inventory fetch failed: ${itemsErr.message}`)

  // Get movements to reverse (everything after the target point in time). Paged: a query
  // returns at most 1,000 rows, and a few months of sales make many more movements.
  const movements: Array<{ inventory_item_id: string; quantity_change: number | string | null }> = []
  const PAGE = 1000
  for (let from = 0; ; from += PAGE) {
    let query = db
      .from('stock_movements')
      .select('inventory_item_id, quantity_change')
      .eq('tenant_id', tenantId)
      .order('id')
      .range(from, from + PAGE - 1)
    query = mode === 'before' ? query.gte('created_at', asOf) : query.gt('created_at', asOf)
    const { data, error: movErr } = await query
    if (movErr) throw new Error(`Stock movements fetch failed: ${movErr.message}`)
    movements.push(...(data ?? []))
    if (!data || data.length < PAGE) break
  }

  // Sum movements to reverse per item
  const adjustments = new Map<string, number>()
  for (const m of movements) {
    const prev = adjustments.get(m.inventory_item_id) ?? 0
    adjustments.set(m.inventory_item_id, prev + Number(m.quantity_change ?? 0))
  }

  return (items ?? []).map(item => ({
    id: item.id,
    // Undo future movements: stock_at_date = current_stock - sum(future movements)
    currentStock: Number(item.current_stock ?? 0) - (adjustments.get(item.id) ?? 0),
    unitCost: Number(item.unit_cost ?? 0),
  }))
}

function computeTotalValue(items: Array<{ currentStock: number; unitCost: number }>): number {
  return Number(items.reduce((sum, item) => sum + item.currentStock * item.unitCost, 0).toFixed(2))
}

async function getPurchasesInPeriod(
  db: SupabaseClient,
  tenantId: string,
  startAt: string,
  endAt: string
): Promise<number> {
  const { data, error } = await db
    .from('invoices')
    .select('total_amount')
    .eq('tenant_id', tenantId)
    .eq('status', 'confirmed')
    .gte('confirmed_at', startAt)
    .lte('confirmed_at', endAt)

  if (error) throw new Error(`Invoice fetch failed: ${error.message}`)
  return (data ?? []).reduce((sum, inv) => sum + Number(inv.total_amount ?? 0), 0)
}

async function getDailyPurchases(
  db: SupabaseClient,
  tenantId: string,
  dateStr: string
): Promise<{ value: number; invoiceIds: string[] }> {
  const dayStart = `${dateStr}T00:00:00Z`
  const dayEnd = `${dateStr}T23:59:59Z`

  const { data, error } = await db
    .from('invoices')
    .select('id, total_amount')
    .eq('tenant_id', tenantId)
    .eq('status', 'confirmed')
    .gte('confirmed_at', dayStart)
    .lte('confirmed_at', dayEnd)

  if (error) return { value: 0, invoiceIds: [] }
  const invoiceIds = (data ?? []).map(i => i.id)
  const value = (data ?? []).reduce((sum, i) => sum + Number(i.total_amount ?? 0), 0)
  return { value, invoiceIds }
}

// ─── Main ───────────────────────────────────────────────────────────
async function main() {
  const tenant = await resolveTenant(supabase, args)
  TENANT_ID = tenant.id
  const range = simRange(args)
  PERIODS = wholeMonthsIn(range.startDate, range.endDate)
  console.log('📊 COGS Period Creation & Closing')
  console.log(`   Tenant: ${tenant.slug}`)
  console.log(`   Months: ${PERIODS.map(p => p.label).join(', ') || 'none (no whole month in range)'}`)
  console.log(`   Dry run: ${DRY_RUN}`)
  console.log()

  // Reconstruct point-in-time inventory from stock_movements to get
  // accurate beginning/ending values for each period.
  let priorEndingValue: number | null = null

  for (const period of PERIODS) {
    console.log(`\n${'═'.repeat(50)}`)
    console.log(`📅 ${period.label}: ${period.startAt.slice(0, 10)} → ${period.endAt.slice(0, 10)}`)
    console.log('═'.repeat(50))

    // 1. Reconstruct ending inventory at period end
    const inventoryItems = await getInventorySnapshotAtDate(supabase, TENANT_ID, period.endAt, 'at')
    const endingValue = computeTotalValue(inventoryItems)

    // 2. Beginning inventory: prior period's ending, or reconstruct at period start
    let beginningValue: number
    if (priorEndingValue !== null) {
      beginningValue = priorEndingValue
    } else {
      const beginItems = await getInventorySnapshotAtDate(supabase, TENANT_ID, period.startAt, 'before')
      beginningValue = computeTotalValue(beginItems)
    }
    beginningValue = Number(beginningValue.toFixed(2))

    // 3. Get purchases in this period
    const purchasesValue = await getPurchasesInPeriod(supabase, TENANT_ID, period.startAt, period.endAt)

    // 4. COGS = beginning + purchases - ending
    const periodicCogs = Number((beginningValue + purchasesValue - endingValue).toFixed(2))

    console.log(`  📦 Beginning inventory: $${beginningValue.toFixed(2)}`)
    console.log(`  🛒 Purchases: $${purchasesValue.toFixed(2)}`)
    console.log(`  📦 Ending inventory: $${endingValue.toFixed(2)}`)
    console.log(`  💰 Periodic COGS: $${periodicCogs.toFixed(2)}`)

    // Carry forward for next period
    priorEndingValue = endingValue

    if (DRY_RUN) {
      console.log(`  ⏭️ Dry run — skipping DB writes`)
      continue
    }

    // 5. Create period (or get existing)
    const { data: existing } = await supabase
      .from('cogs_periods')
      .select('id')
      .eq('tenant_id', TENANT_ID)
      .eq('start_at', period.startAt)
      .eq('end_at', period.endAt)
      .single()

    let periodRow: { id: string } | null = null

    if (existing) {
      periodRow = existing
      console.log(`  ✅ Period already exists: ${periodRow.id}`)
    } else {
      const { data: newPeriod, error: periodErr } = await supabase
        .from('cogs_periods')
        .insert({
          tenant_id: TENANT_ID,
          period_type: 'monthly',
          start_at: period.startAt,
          end_at: period.endAt,
          status: 'open',
          notes: `Simulation: ${period.label}`,
        })
        .select('id')
        .single()

      if (periodErr) {
        console.error(`  ❌ Period creation failed: ${periodErr.message}`)
        continue
      }
      periodRow = newPeriod
      console.log(`  ✅ Period created: ${periodRow.id}`)
    }

    // 6. Snapshot inventory valuations (delete old + re-insert)
    await supabase.from('inventory_valuations').delete().eq('period_id', periodRow.id)
    for (const item of inventoryItems) {
      if (item.currentStock <= 0 && item.unitCost <= 0) continue
      await supabase.from('inventory_valuations').insert({
        tenant_id: TENANT_ID,
        period_id: periodRow.id,
        inventory_item_id: item.id,
        qty_on_hand: item.currentStock,
        unit_cost: item.unitCost,
        value: Number((item.currentStock * item.unitCost).toFixed(2)),
        method: 'wac',
      })
    }
    console.log(`  ✅ Inventory valuations snapshotted (${inventoryItems.length} items)`)

    // 7. Upsert COGS report
    const reportPayload = {
      period_id: periodRow.id,
      tenant_id: TENANT_ID,
      begin_inventory_value: beginningValue,
      purchases_value: purchasesValue,
      end_inventory_value: endingValue,
      periodic_cogs_value: periodicCogs,
      currency: 'USD',
      inputs: {
        simulation: true,
        period: period.label,
        items_counted: inventoryItems.length,
      },
    }

    const { data: existingReport } = await supabase
      .from('cogs_reports')
      .select('id')
      .eq('period_id', periodRow.id)
      .single()

    if (existingReport) {
      const { error: updateErr } = await supabase
        .from('cogs_reports')
        .update(reportPayload)
        .eq('id', existingReport.id)
      if (updateErr) {
        console.error(`  ❌ COGS report update failed: ${updateErr.message}`)
      } else {
        console.log(`  ✅ COGS report updated`)
      }
    } else {
      const { error: insertErr } = await supabase.from('cogs_reports').insert(reportPayload)
      if (insertErr) {
        console.error(`  ❌ COGS report insert failed: ${insertErr.message}`)
      } else {
        console.log(`  ✅ COGS report inserted`)
      }
    }

    // 8. Close the period
    await supabase
      .from('cogs_periods')
      .update({
        status: 'closed',
        closed_at: period.endAt,
        updated_at: period.endAt,
      })
      .eq('id', periodRow.id)
    console.log(`  ✅ Period closed`)

    // 9. Populate ai_cogs_daily_summaries
    console.log(`  📈 Generating daily summaries...`)
    const periodStart = new Date(period.startAt)
    let dailySummariesInserted = 0

    for (let d = 0; d < period.daysInPeriod; d++) {
      const dayDate = new Date(periodStart)
      dayDate.setDate(dayDate.getDate() + d)
      const dateStr = dayDate.toISOString().slice(0, 10)

      const dailyPurchases = await getDailyPurchases(supabase, TENANT_ID, dateStr)

      // Estimate daily values
      const dailyBeginning = Number((beginningValue / period.daysInPeriod).toFixed(2))
      const dailyEnding = Number((endingValue / period.daysInPeriod).toFixed(2))
      const dailyCogs = Number((periodicCogs / period.daysInPeriod).toFixed(2))

      // Check if daily summary already exists
      const { data: existingDaily } = await supabase
        .from('ai_cogs_daily_summaries')
        .select('id')
        .eq('tenant_id', TENANT_ID)
        .eq('summary_date', dateStr)
        .single()

      const dailyPayload = {
        tenant_id: TENANT_ID,
        summary_date: dateStr,
        beginning_inventory_value: dailyBeginning,
        purchases_value: dailyPurchases.value,
        ending_inventory_value: dailyEnding,
        periodic_cogs: dailyCogs,
        contributing_invoice_ids: dailyPurchases.invoiceIds,
        computation_method: 'periodic',
      }

      if (existingDaily) {
        await supabase
          .from('ai_cogs_daily_summaries')
          .update(dailyPayload)
          .eq('id', existingDaily.id)
        dailySummariesInserted++
      } else {
        const { error: dailyErr } = await supabase.from('ai_cogs_daily_summaries').insert(dailyPayload)
        if (dailyErr) {
          console.warn(`    ⚠️ Daily summary ${dateStr}: ${dailyErr.message}`)
        } else {
          dailySummariesInserted++
        }
      }
    }
    console.log(`  ✅ ${dailySummariesInserted} daily summaries inserted`)
  }

  console.log('\n' + '═'.repeat(60))
  console.log(`✅ COGS periods complete${DRY_RUN ? ' (DRY RUN)' : ''}`)
  console.log('═'.repeat(60))
}

main().catch((err) => {
  console.error('💥 COGS period creation failed:', err)
  process.exit(1)
})
