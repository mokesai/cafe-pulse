#!/usr/bin/env node
/**
 * Seed the simulated cafe's menu for a tenant: one COGS product per menu item and one sellable
 * (its single size) that simulated sales are rung up under. Idempotent. Refuses production.
 *
 * Usage:
 *   npx tsx scripts/seed-drink-products.ts [--tenant bigcafe] [--dry-run]
 */
import { devServiceClient, resolveTenant, simVariationId } from './sim-script-env'
import { SIM_PRODUCTS } from './sim-catalog'

async function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const db = devServiceClient(args)
  const tenant = await resolveTenant(db, args)
  console.log(`📦 Seeding simulation menu for ${tenant.slug}${dryRun ? ' (dry run)' : ''}`)

  const { data: products, error } = await db
    .from('cogs_products')
    .select('id, square_item_id')
    .eq('tenant_id', tenant.id)
    .in('square_item_id', SIM_PRODUCTS.map(p => p.catalogId))
  if (error) throw new Error(error.message)
  const productIds = new Map((products ?? []).map(p => [p.square_item_id as string, p.id as string]))

  let addedProducts = 0
  let addedSellables = 0
  for (const p of SIM_PRODUCTS) {
    let productId = productIds.get(p.catalogId)
    if (!productId) {
      console.log(`   + ${p.name}`)
      if (dryRun) continue
      const { data, error: insErr } = await db
        .from('cogs_products')
        .insert({ tenant_id: tenant.id, name: p.name, square_item_id: p.catalogId, category: p.category, is_active: true })
        .select('id')
        .single()
      if (insErr || !data) throw new Error(`${p.name}: ${insErr?.message}`)
      productId = data.id as string
      addedProducts++
    }
    if (dryRun) continue

    const variationId = simVariationId(p.catalogId)
    const { data: sellable, error: selErr } = await db
      .from('cogs_sellables')
      .select('id')
      .eq('tenant_id', tenant.id)
      .eq('square_variation_id', variationId)
      .maybeSingle()
    if (selErr) throw new Error(selErr.message)
    if (!sellable) {
      const { error: insErr } = await db
        .from('cogs_sellables')
        .insert({ tenant_id: tenant.id, product_id: productId, square_variation_id: variationId, name: p.name, is_active: true })
      if (insErr) throw new Error(`${p.name} sellable: ${insErr.message}`)
      addedSellables++
    }
  }

  console.log(`✅ Menu: ${addedProducts} products and ${addedSellables} sellables added (${SIM_PRODUCTS.length} items)`)
}

main().catch(err => {
  console.error('💥 Failed:', err instanceof Error ? err.message : err)
  process.exit(1)
})
