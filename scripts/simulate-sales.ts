#!/usr/bin/env node
/**
 * Cafe Operations Simulation — daily sales (MOK-81, reworked for MOK-262).
 *
 * Generates ~95 sales per weekday and ~58 per weekend day across the menu in sim-catalog.ts and
 * feeds them, day by day, through the same code the nightly Square sales sync uses
 * (processSalesOrders). So:
 *   - drinks with an approved recipe deplete their ingredients (MOK-179);
 *   - drinks without one are recorded with "No approved recipe" and show in AI Recipes with
 *     real "sold in the last 90 days" counts;
 *   - bakery items are taken straight off stock.
 *
 * Re-running is safe: order ids are fixed per tenant and day, so already-recorded sales are skipped.
 * Refuses to run against production.
 *
 * Usage:
 *   SIMULATION_MODE=true npx tsx scripts/simulate-sales.ts [--tenant bigcafe]
 *     [--start-date YYYY-MM-DD] [--end-date YYYY-MM-DD] [--dry-run]
 */
import { argValue, devServiceClient, fmtDate, resolveTenant, simOrderPrefix, simRange, simVariationId } from './sim-script-env'
import { SIM_PRODUCTS, type SimProduct } from './sim-catalog'
import { processSalesOrders, type SquareOrder } from '../src/lib/square/sales-sync'

if (process.env.SIMULATION_MODE !== 'true') {
  console.error('❌ SIMULATION_MODE must be set to "true"')
  process.exit(1)
}

const TIME_SLOTS = [
  { startHour: 8, endHour: 10, weight: 0.4 },
  { startHour: 10, endHour: 11, weight: 0.1 },
  { startHour: 11, endHour: 13, weight: 0.25 },
  { startHour: 13, endHour: 14, weight: 0.05 },
  { startHour: 14, endHour: 16, weight: 0.15 },
  { startHour: 16, endHour: 18, weight: 0.05 },
]

/** Deterministic per day, so a re-run regenerates the same orders and skips them. */
function seededRandom(seed: number): () => number {
  let s = seed % 2147483647
  if (s <= 0) s += 2147483646
  return () => {
    s = (s * 16807) % 2147483647
    return s / 2147483647
  }
}

function pickProduct(rand: () => number): SimProduct {
  const r = rand()
  let cumulative = 0
  for (const p of SIM_PRODUCTS) {
    cumulative += p.weight
    if (r <= cumulative) return p
  }
  return SIM_PRODUCTS[0]
}

function pickTime(day: Date, rand: () => number): Date {
  const r = rand()
  let cumulative = 0
  let slot = TIME_SLOTS[0]
  for (const s of TIME_SLOTS) {
    cumulative += s.weight
    if (r <= cumulative) {
      slot = s
      break
    }
  }
  const hour = slot.startHour + rand() * (slot.endHour - slot.startHour)
  const d = new Date(day)
  d.setUTCHours(Math.floor(hour), Math.floor(rand() * 60), Math.floor(rand() * 60), 0)
  return d
}

const cents = (dollars: number) => Math.round(dollars * 100)

function ordersForDay(day: Date, prefix: string, locationId: string): SquareOrder[] {
  const dayStr = fmtDate(day)
  const rand = seededRandom(Number(dayStr.replace(/-/g, '')))
  const isWeekend = day.getUTCDay() === 0 || day.getUTCDay() === 6
  const count = isWeekend ? Math.floor(48 + rand() * 20) : Math.floor(85 + rand() * 20)

  const sales = Array.from({ length: count }, () => {
    const product = pickProduct(rand)
    const time = pickTime(day, rand)
    const price = product.priceRange[0] + rand() * (product.priceRange[1] - product.priceRange[0])
    return { product, time, price, card: rand() > 0.3 }
  }).sort((a, b) => a.time.getTime() - b.time.getTime())

  return sales.map((sale, i) => {
    const money = { amount: cents(sale.price), currency: 'USD' }
    const variationId = simVariationId(sale.product.catalogId)
    return {
      id: `${prefix}${dayStr.replace(/-/g, '')}-${String(i + 1).padStart(4, '0')}`,
      location_id: locationId,
      order_number: `SIM-${dayStr.replace(/-/g, '')}-${i + 1}`,
      created_at: sale.time.toISOString(),
      tenders: [{ amount_money: money, type: sale.card ? 'CARD' : 'CASH' }],
      line_items: [
        {
          uid: `${i + 1}`,
          catalog_object_id: variationId,
          variation_id: variationId,
          name: sale.product.name,
          quantity: '1',
          base_price_money: money,
          gross_sales_money: money,
        },
      ],
    } as SquareOrder
  })
}

async function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  // processSalesOrders logs an audit line per order; only show them with --verbose.
  if (!args.includes('--verbose')) console.info = () => {}
  const db = devServiceClient(args)
  const tenant = await resolveTenant(db, args)
  const { startDate, endDate } = simRange(args)
  const locationId = argValue(args, '--location', 'SIM-LOCATION-001')
  const prefix = simOrderPrefix(tenant)

  console.log('☕ Cafe Sales Simulation')
  console.log(`   Tenant:  ${tenant.slug}`)
  console.log(`   Period:  ${startDate} to ${endDate}`)
  console.log(`   Dry run: ${dryRun}`)

  // A sync run row the sales point at. Marked 'error' so the real Square sync never takes its
  // watermark from it.
  let syncRunId = 'dry-run'
  if (!dryRun) {
    const { data, error } = await db
      .from('inventory_sales_sync_runs')
      .insert({ tenant_id: tenant.id, status: 'error', error_message: 'Simulated sales (not a Square sync)' })
      .select('id')
      .single()
    if (error || !data) throw new Error(`Sync run: ${error?.message}`)
    syncRunId = data.id as string
  }

  const totals = { orders: 0, recipeLines: 0, noRecipeLines: 0, stocked: 0, depletions: 0 }
  for (let day = new Date(`${startDate}T00:00:00Z`); fmtDate(day) <= endDate; day.setUTCDate(day.getUTCDate() + 1)) {
    const orders = ordersForDay(day, prefix, locationId)
    const { metrics } = await processSalesOrders(db, tenant.id, orders, { syncRunId, dryRun })
    totals.orders += metrics.ordersProcessed
    totals.recipeLines += metrics.recipeLines
    totals.noRecipeLines += metrics.noRecipeLines
    totals.stocked += metrics.autoDecrements
    totals.depletions += metrics.ingredientDepletions
    console.log(
      `  ${fmtDate(day)}: ${metrics.ordersProcessed}/${orders.length} new · ` +
        `${metrics.recipeLines} by recipe · ${metrics.noRecipeLines} no recipe · ${metrics.autoDecrements} stocked`,
    )
  }

  if (!dryRun) {
    await db
      .from('inventory_sales_sync_runs')
      .update({ finished_at: new Date().toISOString(), orders_processed: totals.orders, auto_decrements: totals.stocked })
      .eq('id', syncRunId)
  }

  console.log('\n' + '═'.repeat(60))
  console.log(`✅ Sales simulation complete${dryRun ? ' (DRY RUN)' : ''}`)
  console.log(`   New orders:            ${totals.orders}`)
  console.log(`   Lines with a recipe:   ${totals.recipeLines} (${totals.depletions} ingredient depletions)`)
  console.log(`   Lines with no recipe:  ${totals.noRecipeLines}`)
  console.log(`   Stocked items sold:    ${totals.stocked}`)
  console.log('═'.repeat(60))
}

main().catch(err => {
  console.error('❌ Sales simulation failed:', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
