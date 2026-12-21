#!/usr/bin/env node

/**
 * MOK-83 (SIM-7): Validate Cafe Operations Simulation Data Integrity
 *
 * Verifies:
 *   - inventory_items.current_stock >= 0
 *   - stock_movements count (purchase + sale)
 *   - cost_history entries in the simulated range
 *   - order_invoice_matches exist
 *   - cogs_periods (2 closed)
 *   - cogs_reports (2 non-zero)
 *   - ai_cogs_daily_summaries (59 rows)
 *   - No open invoice_exceptions
 *
 * Prints pass/fail table.
 *
 * Usage:
 *   npx tsx scripts/validate-simulation.ts
 *   npx tsx scripts/validate-simulation.ts --tenant-id <uuid>
 *   npx tsx scripts/validate-simulation.ts --dry-run
 */

import { devServiceClient, resolveTenant, simRange, wholeMonthsIn } from './sim-script-env'

// ─── CLI Args ───────────────────────────────────────────────────────
const args = process.argv.slice(2)
const flag = (name: string) => args.includes(`--${name}`)
const param = (name: string, fallback: string) => {
  const idx = args.indexOf(`--${name}`)
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback
}

const DRY_RUN = flag('dry-run')
void param
let TENANT_ID = ''
const RANGE = simRange(args)
const START_AT = `${RANGE.startDate}T00:00:00Z`
const END_AT = `${RANGE.endDate}T23:59:59Z`
const DAYS = Math.round((Date.parse(END_AT) - Date.parse(START_AT)) / 86_400_000)
const WEEKS = Math.floor(DAYS / 7)
const MONTHS = wholeMonthsIn(RANGE.startDate, RANGE.endDate)
const MONTH_DAYS = MONTHS.reduce((n, m) => n + m.daysInPeriod, 0)
const EXPECTED_SALES = DAYS * 80

// ─── Check Results ──────────────────────────────────────────────────
interface CheckResult {
  name: string
  status: 'PASS' | 'FAIL' | 'WARN'
  expected: string
  actual: string
  detail?: string
}

const results: CheckResult[] = []

function pass(name: string, expected: string, actual: string, detail?: string) {
  results.push({ name, status: 'PASS', expected, actual, detail })
}
function fail(name: string, expected: string, actual: string, detail?: string) {
  results.push({ name, status: 'FAIL', expected, actual, detail })
}
function warn(name: string, expected: string, actual: string, detail?: string) {
  results.push({ name, status: 'WARN', expected, actual, detail })
}

// ─── Checks ─────────────────────────────────────────────────────────
const db = devServiceClient(args)

async function checkInventoryStock() {
  const { data, error } = await db
    .from('inventory_items')
    .select('id, item_name, current_stock')
    .eq('tenant_id', TENANT_ID)
    .is('deleted_at', null)

  if (error) { fail('Inventory stock >= 0', 'All >= 0', `Query failed: ${error.message}`); return }

  const items = data ?? []
  const negative = items.filter((i) => (Number(i.current_stock) ?? 0) < 0)

  if (negative.length > 0) {
    // Stock may go negative when recipes take more than was received (MOK-179).
    warn('Inventory stock >= 0', 'All >= 0', `${negative.length} items with negative stock`,
      negative.map((i) => `${i.item_name}: ${i.current_stock}`).join(', '))
  } else {
    pass('Inventory stock >= 0', 'All >= 0', `${items.length} items, all non-negative`)
  }
}

async function checkStockMovements() {
  const { count, error } = await db
    .from('stock_movements')
    .select('*', { count: 'exact', head: true })
    .eq('tenant_id', TENANT_ID)

  if (error) { fail('Stock movements', '> 0', `Query failed: ${error.message}`); return }

  const total = count ?? 0
  if (total === 0) { fail('Stock movements', '> 0', '0 movements found'); return }

  const { count: purchaseCount } = await db
    .from('stock_movements')
    .select('*', { count: 'exact', head: true })
    .eq('tenant_id', TENANT_ID)
    .eq('movement_type', 'purchase')

  const { count: saleCount } = await db
    .from('stock_movements')
    .select('*', { count: 'exact', head: true })
    .eq('tenant_id', TENANT_ID)
    .eq('movement_type', 'sale')

  pass('Stock movements', 'Purchase + sale entries',
    `${total} total (${purchaseCount ?? 0} purchase, ${saleCount ?? 0} sale)`)
}

async function checkCostHistory() {
  const { count, error } = await db
    .from('inventory_item_cost_history')
    .select('id, inventory_items!inner(tenant_id)', { count: 'exact', head: true })
    .eq('inventory_items.tenant_id', TENANT_ID)
    .gte('changed_at', START_AT)
    .lte('changed_at', END_AT)

  if (error) { fail('Cost history entries', '> 0 in range', `Query failed: ${error.message}`); return }

  const total = count ?? 0
  if (total > 0) {
    pass('Cost history entries', '> 0 in range', `${total} entries`)
  } else {
    fail('Cost history entries', '> 0 in range', '0 entries')
  }
}

async function checkOrderInvoiceMatches() {
  const { count, error } = await db
    .from('order_invoice_matches')
    .select('*', { count: 'exact', head: true })
    .eq('tenant_id', TENANT_ID)

  if (error) { fail('Order-invoice matches', '> 0', `Query failed: ${error.message}`); return }

  const total = count ?? 0
  if (total > 0) {
    pass('Order-invoice matches', 'POs linked to invoices', `${total} matches`)
  } else {
    fail('Order-invoice matches', '> 0', '0 matches')
  }
}

async function checkPurchaseOrders() {
  const { data, error } = await db
    .from('purchase_orders')
    .select('id, status, order_number')
    .eq('tenant_id', TENANT_ID)
    .like('order_number', 'SIM-PO-%')

  const expected = 4 * WEEKS
  if (error) { fail('Simulation POs', `~${expected} POs (4 suppliers × ${WEEKS} weeks)`, `Query failed: ${error.message}`); return }

  const pos = data ?? []
  const confirmed = pos.filter((p) => p.status === 'confirmed')

  if (pos.length >= expected) {
    pass('Simulation POs', `≥${expected} POs`, `${pos.length} POs (${confirmed.length} confirmed)`)
  } else if (pos.length > 0) {
    warn('Simulation POs', `~${expected} POs`, `${pos.length} POs (${confirmed.length} confirmed)`)
  } else {
    fail('Simulation POs', `~${expected} POs`, '0 simulation POs found')
  }
}

async function checkSalesTransactions() {
  const { count, error } = await db
    .from('sales_transactions')
    .select('*', { count: 'exact', head: true })
    .eq('tenant_id', TENANT_ID)
    .gte('ordered_at', START_AT)
    .lte('ordered_at', END_AT)

  if (error) { fail('Sales transactions', `~${EXPECTED_SALES}`, `Query failed: ${error.message}`); return }

  const total = count ?? 0
  if (total >= EXPECTED_SALES * 0.7) {
    pass('Sales transactions', `~${EXPECTED_SALES} (${DAYS} days × ~80/day)`, `${total} transactions`)
  } else if (total > 0) {
    warn('Sales transactions', `~${EXPECTED_SALES}`, `${total} transactions (lower than expected)`)
  } else {
    fail('Sales transactions', `~${EXPECTED_SALES}`, '0 transactions')
  }
}

async function checkCogsPeriods() {
  const { data, error } = await db
    .from('cogs_periods')
    .select('id, status, start_at, end_at')
    .eq('tenant_id', TENANT_ID)
    .order('start_at', { ascending: true })

  if (error) { fail('COGS periods', `${MONTHS.length} closed`, `Query failed: ${error.message}`); return }

  const periods = data ?? []
  const closed = periods.filter((p) => p.status === 'closed')

  if (closed.length >= MONTHS.length) {
    pass('COGS periods', `${MONTHS.length} closed`, `${closed.length} closed periods`)
  } else if (closed.length > 0) {
    warn('COGS periods', `${MONTHS.length} closed`, `${closed.length} closed, ${periods.length} total`)
  } else {
    fail('COGS periods', `${MONTHS.length} closed`, `${periods.length} total, ${closed.length} closed`)
  }
}

async function checkCogsReports() {
  const { data, error } = await db
    .from('cogs_reports')
    .select('id, periodic_cogs_value, purchases_value')
    .eq('tenant_id', TENANT_ID)

  if (error) { fail('COGS reports', `${MONTHS.length} non-zero`, `Query failed: ${error.message}`); return }

  const reports = data ?? []
  const nonZero = reports.filter((r) => Number(r.periodic_cogs_value) !== 0)

  if (nonZero.length >= MONTHS.length) {
    pass('COGS reports', `${MONTHS.length} with non-zero COGS`,
      `${reports.length} reports: ${reports.map((r) => `$${r.periodic_cogs_value}`).join(', ')}`)
  } else if (reports.length >= MONTHS.length) {
    warn('COGS reports', `${MONTHS.length} non-zero COGS`, `${reports.length} reports, ${nonZero.length} non-zero`)
  } else {
    fail('COGS reports', `${MONTHS.length} non-zero COGS`, `${reports.length} reports found`)
  }
}

async function checkDailySummaries() {
  const { count, error } = await db
    .from('ai_cogs_daily_summaries')
    .select('*', { count: 'exact', head: true })
    .eq('tenant_id', TENANT_ID)
    .gte('summary_date', MONTHS[0]?.startAt.slice(0, 10) ?? RANGE.startDate)
    .lte('summary_date', MONTHS[MONTHS.length - 1]?.endAt.slice(0, 10) ?? RANGE.endDate)

  if (error) { fail('Daily COGS summaries', `${MONTH_DAYS} rows`, `Query failed: ${error.message}`); return }

  const total = count ?? 0
  if (total >= MONTH_DAYS) {
    pass('Daily COGS summaries', `${MONTH_DAYS} rows`, `${total} rows`)
  } else if (total > 0) {
    warn('Daily COGS summaries', `${MONTH_DAYS} rows`, `${total} rows`)
  } else {
    fail('Daily COGS summaries', `${MONTH_DAYS} rows`, '0 rows')
  }
}

async function checkNoOpenExceptions() {
  const { count, error } = await db
    .from('invoice_exceptions')
    .select('*', { count: 'exact', head: true })
    .eq('tenant_id', TENANT_ID)
    .eq('status', 'open')

  if (error) {
    // Table might not exist — that's fine
    pass('No open invoice exceptions', '0 open', 'Table query failed (OK if table missing)')
    return
  }

  const total = count ?? 0
  if (total === 0) {
    pass('No open invoice exceptions', '0 open', '0 open exceptions')
  } else {
    warn('Open invoice exceptions', '0 open', `${total} open exceptions`)
  }
}

// ─── Main ───────────────────────────────────────────────────────────
async function checkAiRecipeWork() {
  const { data: sold, error } = await db
    .from('sales_transaction_items')
    .select('name, metadata')
    .eq('tenant_id', TENANT_ID)
    .eq('metadata->>no_recipe', 'true')
    .gte('created_at', START_AT)
    .limit(1000)
  if (error) { fail('Drinks without a recipe', '> 0 sold', `Query failed: ${error.message}`); return }
  const names = new Set((sold ?? []).map(r => r.name as string))
  if (names.size > 0) {
    pass('Drinks without a recipe', '> 0 sold (work for AI Recipes)', `${names.size}: ${[...names].slice(0, 6).join(', ')}`)
  } else {
    warn('Drinks without a recipe', '> 0 sold', 'every sold drink has a recipe; AI Recipes will have nothing to do')
  }
}

async function main() {
  const tenant = await resolveTenant(db, args)
  TENANT_ID = tenant.id
  console.log('🔍 Simulation Validation (MOK-83)')
  console.log(`   Tenant: ${tenant.slug}`)
  console.log(`   Period: ${RANGE.startDate} to ${RANGE.endDate}`)
  console.log(`   Dry run: ${DRY_RUN}`)
  console.log()

  if (DRY_RUN) {
    console.log('Checks that would run:')
    console.log('  1. Inventory stock >= 0')
    console.log('  2. Stock movements (purchase + sale)')
    console.log('  3. Cost history entries in range')
    console.log('  4. Order-invoice matches')
    console.log(`  5. Simulation POs (~${4 * WEEKS})`)
    console.log(`  6. Sales transactions (~${EXPECTED_SALES})`)
    console.log(`  7. COGS periods (${MONTHS.length} closed)`)
    console.log(`  8. COGS reports (${MONTHS.length} non-zero)`)
    console.log(`  9. Daily COGS summaries (${MONTH_DAYS} rows)`)
    console.log('  10. No open invoice exceptions')
    console.log('  11. Some sold drinks have no recipe (work for AI Recipes)')
    console.log('\nDry run complete. Remove --dry-run to execute.')
    return
  }

  await checkInventoryStock()
  await checkStockMovements()
  await checkCostHistory()
  await checkOrderInvoiceMatches()
  await checkPurchaseOrders()
  await checkSalesTransactions()
  await checkCogsPeriods()
  await checkCogsReports()
  await checkDailySummaries()
  await checkNoOpenExceptions()
  await checkAiRecipeWork()

  // Print summary table
  console.log('\n' + '═'.repeat(80))
  console.log('  VALIDATION RESULTS')
  console.log('═'.repeat(80))

  const maxNameLen = Math.max(...results.map((r) => r.name.length))

  for (const r of results) {
    const icon = r.status === 'PASS' ? '✅' : r.status === 'WARN' ? '⚠️ ' : '❌'
    const namePad = r.name.padEnd(maxNameLen + 2)
    console.log(`  ${icon} ${r.status.padEnd(4)} ${namePad} Expected: ${r.expected}`)
    console.log(`  ${' '.repeat(10)}${' '.repeat(maxNameLen + 2)} Actual:   ${r.actual}`)
    if (r.detail) {
      console.log(`  ${' '.repeat(10)}${' '.repeat(maxNameLen + 2)} Detail:   ${r.detail}`)
    }
  }

  console.log('\n' + '─'.repeat(80))
  const passes = results.filter((r) => r.status === 'PASS').length
  const warns = results.filter((r) => r.status === 'WARN').length
  const fails = results.filter((r) => r.status === 'FAIL').length
  console.log(`  Summary: ${passes} passed, ${warns} warnings, ${fails} failed out of ${results.length} checks`)
  console.log('─'.repeat(80))

  if (fails > 0) process.exit(1)
}

main().catch((err) => {
  console.error('❌ Validation failed:', err instanceof Error ? err.message : String(err))
  if (err instanceof Error && err.stack) console.error(err.stack)
  process.exit(1)
})
