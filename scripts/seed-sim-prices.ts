/**
 * MOK-184: give simulated menu items a menu price, so the Margins view has data on a
 * tenant whose menu does not come from Square. Uses the low end of each product's
 * priceRange in sim-catalog.ts. Prices go through the same dated close/open logic
 * as the Square catalog sync, marked source = 'simulation'.
 *
 * Usage: npx tsx scripts/seed-sim-prices.ts --env <file> --tenant <slug|uuid> [--dry-run]
 * Refuses the production project (see devServiceClient).
 */
import { devServiceClient, resolveTenant, simVariationId } from './sim-script-env'
import { SIM_PRODUCTS } from './sim-catalog'
import { applyPricePlan, loadOpenPrices, planPriceChanges } from '../src/lib/cogs/sellable-prices'

async function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const db = devServiceClient(args)
  const tenant = await resolveTenant(db, args)

  const variationIds = SIM_PRODUCTS.map(p => simVariationId(p.catalogId))
  const { data: sellables, error } = await db
    .from('cogs_sellables')
    .select('id, square_variation_id')
    .eq('tenant_id', tenant.id)
    .in('square_variation_id', variationIds)
  if (error) throw new Error(error.message)
  const sellableByVariation = new Map((sellables ?? []).map(s => [s.square_variation_id, s.id as string]))

  const catalog = SIM_PRODUCTS.flatMap(p => {
    const sellableId = sellableByVariation.get(simVariationId(p.catalogId))
    if (!sellableId) {
      console.log(`  skip ${p.name}: no sellable (run seed-drink-products first)`)
      return []
    }
    return [{ sellable_id: sellableId, price_cents: Math.round(p.priceRange[0] * 100), currency: 'USD' }]
  })

  const plan = planPriceChanges(await loadOpenPrices(db, tenant.id), catalog)
  console.log(`💲 Menu prices for ${tenant.slug}: ${plan.insert.length} to set, ${plan.closeIds.length} to close, ${plan.unchanged} unchanged`)
  if (dryRun) {
    console.log('  Dry run: nothing written')
    return
  }
  await applyPricePlan(db, tenant.id, plan, { source: 'simulation' })
  console.log('✅ Done')
}

main().catch(err => {
  console.error('❌', err instanceof Error ? err.message : err)
  process.exit(1)
})
