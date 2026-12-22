#!/usr/bin/env node
/**
 * Remove one tenant's simulated activity so the simulation can be run again from scratch:
 * simulated sales, POs, invoices, stock movements and cost history on the SEED-* inventory,
 * simulation COGS periods (with their reports and valuations), and the simulated sync runs.
 * SEED-* stock goes back to 0. The simulated menu, inventory rows, recipes and AI estimates are
 * kept. Only rows the simulation made are touched, and only for this tenant. Refuses production.
 *
 * Usage:
 *   SIMULATION_MODE=true npx tsx scripts/cleanup-simulation.ts [--tenant bigcafe]
 */
import { devServiceClient, resolveTenant } from './sim-script-env'

if (process.env.SIMULATION_MODE !== 'true') {
  console.error('❌ SIMULATION_MODE must be set to "true"')
  process.exit(1)
}

async function run(label: string, query: PromiseLike<{ error: { message: string } | null; count?: number | null }>) {
  const { error, count } = await query
  if (error) throw new Error(`${label}: ${error.message}`)
  console.log(`  ✓ ${label}${typeof count === 'number' ? ` (${count})` : ''}`)
}

async function main() {
  const args = process.argv.slice(2)
  const db = devServiceClient(args)
  const tenant = await resolveTenant(db, args)
  console.log(`🧹 Cleaning up simulation data for ${tenant.slug}`)
  if (args.includes('--dry-run')) {
    console.log('   Dry run: nothing deleted.')
    return
  }

  const { data: items, error: itemErr } = await db
    .from('inventory_items')
    .select('id')
    .eq('tenant_id', tenant.id)
    .like('square_item_id', 'SEED-%')
  if (itemErr) throw new Error(itemErr.message)
  const itemIds = (items ?? []).map(i => i.id as string)

  if (itemIds.length > 0) {
    await run(
      'stock movements on simulated inventory',
      db.from('stock_movements').delete({ count: 'exact' }).eq('tenant_id', tenant.id).in('inventory_item_id', itemIds),
    )
    await run(
      'cost history on simulated inventory',
      db.from('inventory_item_cost_history').delete({ count: 'exact' }).in('inventory_item_id', itemIds),
    )
  }
  await run(
    'simulated sales',
    db.from('sales_transactions').delete({ count: 'exact' }).eq('tenant_id', tenant.id).like('square_order_id', 'SIM-SALE-%'),
  )
  await run(
    'simulated sync runs',
    db.from('inventory_sales_sync_runs').delete({ count: 'exact' }).eq('tenant_id', tenant.id).like('error_message', 'Simulated sales%'),
  )
  await run(
    'order-invoice matches',
    db.from('order_invoice_matches').delete({ count: 'exact' }).eq('tenant_id', tenant.id).eq('match_method', 'simulation'),
  )
  await run(
    'simulated invoices',
    db.from('invoices').delete({ count: 'exact' }).eq('tenant_id', tenant.id).like('invoice_number', 'SIM-INV-%'),
  )
  await run(
    'simulated purchase orders',
    db.from('purchase_orders').delete({ count: 'exact' }).eq('tenant_id', tenant.id).like('order_number', 'SIM-PO-%'),
  )
  if (itemIds.length > 0) {
    await run('simulated stock reset to 0', db.from('inventory_items').update({ current_stock: 0 }).eq('tenant_id', tenant.id).in('id', itemIds))
  }

  const { data: periods, error: perErr } = await db
    .from('cogs_periods')
    .select('id, start_at, end_at')
    .eq('tenant_id', tenant.id)
    .like('notes', 'Simulation:%')
  if (perErr) throw new Error(perErr.message)
  for (const p of periods ?? []) {
    await run(`valuations for period ${p.start_at.slice(0, 10)}`, db.from('inventory_valuations').delete().eq('period_id', p.id))
    await run(`COGS report for period ${p.start_at.slice(0, 10)}`, db.from('cogs_reports').delete().eq('period_id', p.id))
    await run(
      `daily summaries ${p.start_at.slice(0, 10)}..${p.end_at.slice(0, 10)}`,
      db
        .from('ai_cogs_daily_summaries')
        .delete()
        .eq('tenant_id', tenant.id)
        .gte('summary_date', p.start_at.slice(0, 10))
        .lte('summary_date', p.end_at.slice(0, 10)),
    )
    await run(`period ${p.start_at.slice(0, 10)}`, db.from('cogs_periods').delete().eq('id', p.id).eq('tenant_id', tenant.id))
  }

  console.log('✅ Cleanup complete. Run scripts/full_simulation.sh to simulate again.')
}

main().catch(err => {
  console.error('❌ Cleanup failed:', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
