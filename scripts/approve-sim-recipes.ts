#!/usr/bin/env node
/**
 * Approve Sim Recipes (dev / test data)
 *
 * Approves a tenant's pending AI recipe estimates through the same checks and single-transaction
 * approval as the admin Approve button (MOK-180): lines must use the tenant's own items and a
 * unit that can come off stock, and each approval writes a new recipe version. Estimates that
 * fail the checks are left pending and listed. Refuses to run against production.
 *
 * Usage:
 *   npx tsx scripts/approve-sim-recipes.ts [--tenant <uuid>] [--dry-run] [--env .env.local]
 */
import { argValue, BIGCAFE_TENANT_ID, devServiceClient } from './sim-script-env'
import { approveEstimate } from '../src/lib/cogs/approve-estimate'
import { validateRecipeLines } from '../src/lib/cogs/recipe-lines'

async function main() {
  const args = process.argv.slice(2)
  const supabase = devServiceClient(args)
  const tenantId = argValue(args, '--tenant', BIGCAFE_TENANT_ID)
  const dryRun = args.includes('--dry-run')

  const { data: estimates, error } = await supabase
    .from('ai_recipe_estimates')
    .select('id, product_name, estimated_ingredients')
    .eq('tenant_id', tenantId)
    .in('review_status', ['pending', 'edited'])
    .order('product_name')
  if (error) throw new Error(error.message)
  if (!estimates?.length) {
    console.log('No pending estimates.')
    return
  }

  let approved = 0
  let blocked = 0
  for (const est of estimates) {
    const name = est.product_name || est.id
    if (dryRun) {
      const check = await validateRecipeLines(supabase, tenantId, est.estimated_ingredients)
      if (check.ok) approved++
      else blocked++
      console.log(check.ok ? `  ✓ ${name}` : `  ✗ ${name}: ${check.errors.join('; ')}`)
      continue
    }
    const result = await approveEstimate(supabase, tenantId, est.id, { actorId: null })
    if (result.ok) {
      approved++
      console.log(`  ✅ ${name} (${result.lineCount} lines)`)
    } else {
      blocked++
      console.log(`  ⚠️  ${name}: ${result.error}${result.details ? ` — ${result.details.join('; ')}` : ''}`)
    }
  }
  console.log(`\n${dryRun ? 'Would approve' : 'Approved'} ${approved}; ${blocked} need fixing in /admin/cogs.`)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
