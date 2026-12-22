#!/usr/bin/env node
/**
 * Seed the simulated cafe's suppliers and inventory (ingredients and bakery items) for a tenant.
 * Rows are matched by square_item_id (SEED-*); existing rows get their unit, cost and container
 * size brought up to date, and their stock is left alone. Refuses to run against production.
 *
 * Usage:
 *   SIMULATION_MODE=true npx tsx scripts/seed-drink-ingredients.ts [--tenant bigcafe] [--dry-run]
 */
import { devServiceClient, resolveTenant } from './sim-script-env'
import { SIM_INVENTORY, SIM_SUPPLIERS, soldAsVariation } from './sim-catalog'

if (process.env.SIMULATION_MODE !== 'true') {
  console.error('❌ SIMULATION_MODE must be set to "true" to run this script')
  process.exit(1)
}

async function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const db = devServiceClient(args)
  const tenant = await resolveTenant(db, args)
  console.log(`🌱 Seeding simulation suppliers and inventory for ${tenant.slug}${dryRun ? ' (dry run)' : ''}`)

  // Suppliers: find by name, create if missing.
  const supplierIds = new Map<string, string>()
  const { data: suppliers, error: supErr } = await db
    .from('suppliers')
    .select('id, name')
    .eq('tenant_id', tenant.id)
    .in('name', [...SIM_SUPPLIERS])
  if (supErr) throw new Error(supErr.message)
  for (const s of suppliers ?? []) supplierIds.set(s.name as string, s.id as string)
  for (const name of SIM_SUPPLIERS) {
    if (supplierIds.has(name)) continue
    console.log(`   + supplier ${name}`)
    if (dryRun) continue
    const { data, error } = await db
      .from('suppliers')
      .insert({ tenant_id: tenant.id, name, is_active: true })
      .select('id')
      .single()
    if (error || !data) throw new Error(`Supplier ${name}: ${error?.message}`)
    supplierIds.set(name, data.id as string)
  }

  const { data: existing, error: invErr } = await db
    .from('inventory_items')
    .select('id, square_item_id')
    .eq('tenant_id', tenant.id)
    .like('square_item_id', 'SEED-%')
    .is('deleted_at', null)
  if (invErr) throw new Error(invErr.message)
  const existingBySquareId = new Map((existing ?? []).map(r => [r.square_item_id as string, r.id as string]))

  let inserted = 0
  let updated = 0
  for (const item of SIM_INVENTORY) {
    const definition = {
      supplier_id: supplierIds.get(item.supplier) ?? null,
      item_name: item.item_name,
      unit_type: item.unit_type,
      unit_cost: item.unit_cost,
      item_type: item.item_type,
      is_ingredient: item.item_type === 'ingredient',
      content_qty: item.content_qty ?? null,
      content_unit: item.content_unit ?? null,
      square_variation_id: soldAsVariation(item),
      pack_size: 1,
    }
    const id = existingBySquareId.get(item.square_item_id)
    if (dryRun) {
      console.log(`   ${id ? '~' : '+'} ${item.item_name}`)
      continue
    }
    if (id) {
      const { error } = await db.from('inventory_items').update(definition).eq('id', id).eq('tenant_id', tenant.id)
      if (error) throw new Error(`${item.item_name}: ${error.message}`)
      updated++
    } else {
      const { error } = await db.from('inventory_items').insert({
        tenant_id: tenant.id,
        square_item_id: item.square_item_id,
        current_stock: 0,
        minimum_threshold: 5,
        reorder_point: 10,
        location: 'main',
        ...definition,
      })
      if (error) throw new Error(`${item.item_name}: ${error.message}`)
      inserted++
    }
  }

  console.log(`✅ Inventory: ${inserted} added, ${updated} updated (${SIM_INVENTORY.length} items)`)
}

main().catch(err => {
  console.error('❌ Fatal error:', err instanceof Error ? err.message : err)
  process.exit(1)
})
