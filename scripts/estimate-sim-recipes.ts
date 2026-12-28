#!/usr/bin/env node
/**
 * Estimate Sim Recipes (dev / test data)
 *
 * Asks the AI for recipe estimates for a tenant's busiest products that are missing a recipe,
 * using the same batch code as the admin "Estimate next batch" button (MOK-181). Estimates land
 * in ai_recipe_estimates as pending; approve them in /admin/cogs or with approve-sim-recipes.
 * Products with a recipe or a pending estimate are skipped. If a batch is already running it is
 * resumed. Refuses to run against production.
 *
 * Usage:
 *   npx tsx scripts/estimate-sim-recipes.ts --dry-run
 *   npx tsx scripts/estimate-sim-recipes.ts [--tenant <uuid>] [--limit 25] [--env .env.local]
 *
 * Needs SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL), SUPABASE_SECRET_KEY and OPENROUTER_API_KEY.
 */
import { argValue, BIGCAFE_TENANT_ID, devServiceClient } from './sim-script-env'
import { createEstimateBatch, latestBatchStatus, processEstimateBatch } from '../src/lib/cogs/estimate-batches'

async function main() {
  const args = process.argv.slice(2)
  const supabase = devServiceClient(args)
  const tenantId = argValue(args, '--tenant', BIGCAFE_TENANT_ID)
  const limit = Number(argValue(args, '--limit', '25'))
  const dryRun = args.includes('--dry-run')

  const created = await createEstimateBatch(supabase, tenantId, { actorId: null, limit, dryRun })
  let batchId: string | null = null
  if (!created.ok) {
    console.error(`${created.batchId ? '⏩' : '❌'} ${created.error}`)
    if (!created.batchId || dryRun) process.exit(created.batchId ? 0 : 1)
    console.log(`   Resuming batch ${created.batchId}`)
    batchId = created.batchId
  } else {
    const p = created.preview
    console.log(
      `${dryRun ? 'Would estimate' : 'Estimating'} ${p.product_ids.length} of ${p.missing_total} missing products (~$${p.estimated_cost_usd.toFixed(2)})`,
    )
    p.product_names.forEach(n => console.log(`  • ${n}`))
    if (created.dryRun) return
    batchId = created.batchId
  }

  const result = await processEstimateBatch(supabase, tenantId, batchId)
  const status = await latestBatchStatus(supabase, tenantId)
  console.log(
    `✅ ${result.done} estimated, ${result.skipped} skipped, ${result.failed} failed${status?.status === 'done' ? '' : ' (batch still running)'}`,
  )
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
