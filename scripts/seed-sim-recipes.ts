#!/usr/bin/env node
/**
 * Seed approved recipes for some of the simulated drinks, so sales of those drinks deplete their
 * ingredients and the rest are left for AI Recipes (/admin/cogs) to estimate.
 *
 * --recipes 3 (default): Latte, Double Espresso, Iced Tea. --recipes all | none | <n>.
 * A product that already has a recipe in effect is skipped. Recipes take effect from
 * --start-date, so simulated sales in the range use them. Lines are checked the same way the
 * admin approval checks them. Refuses production.
 *
 * Usage:
 *   npx tsx scripts/seed-sim-recipes.ts [--tenant bigcafe] [--recipes 3] [--start-date YYYY-MM-DD]
 */
import { argValue, devServiceClient, resolveTenant, simRange } from './sim-script-env'
import { DEFAULT_RECIPE_PRODUCTS, SIM_RECIPES } from './sim-catalog'
import { validateRecipeLines } from '../src/lib/cogs/recipe-lines'

function recipeProducts(choice: string): string[] {
  const all = [...DEFAULT_RECIPE_PRODUCTS, ...Object.keys(SIM_RECIPES).filter(n => !DEFAULT_RECIPE_PRODUCTS.includes(n))]
  if (choice === 'all') return all
  if (choice === 'none') return []
  const n = Number(choice)
  if (!Number.isInteger(n) || n < 0) {
    console.error('--recipes must be all, none or a whole number')
    process.exit(1)
  }
  return all.slice(0, n)
}

async function main() {
  const args = process.argv.slice(2)
  const db = devServiceClient(args)
  const tenant = await resolveTenant(db, args)
  const { startDate } = simRange(args)
  const names = recipeProducts(argValue(args, '--recipes', String(DEFAULT_RECIPE_PRODUCTS.length)))
  console.log(`🥤 Seeding ${names.length} simulation recipes for ${tenant.slug}, effective ${startDate}`)
  if (names.length === 0) return

  const [{ data: items, error: itemErr }, { data: products, error: prodErr }] = await Promise.all([
    db.from('inventory_items').select('id, item_name').eq('tenant_id', tenant.id).like('square_item_id', 'SEED-%').is('deleted_at', null),
    db.from('cogs_products').select('id, name').eq('tenant_id', tenant.id).like('square_item_id', 'SIM-%').in('name', names),
  ])
  if (itemErr) throw new Error(itemErr.message)
  if (prodErr) throw new Error(prodErr.message)
  const itemIds = new Map((items ?? []).map(i => [i.item_name as string, i.id as string]))
  const productIds = new Map((products ?? []).map(p => [p.name as string, p.id as string]))

  const { data: current, error: curErr } = await db
    .from('cogs_product_recipes')
    .select('product_id')
    .eq('tenant_id', tenant.id)
    .in('product_id', [...productIds.values()])
    .is('effective_to', null)
  if (curErr) throw new Error(curErr.message)
  const hasRecipe = new Set((current ?? []).map(r => r.product_id as string))

  let created = 0
  for (const name of names) {
    const productId = productIds.get(name)
    if (!productId) {
      console.warn(`  ⚠️  ${name}: product not found (run seed-drink-products first)`)
      continue
    }
    if (hasRecipe.has(productId)) {
      console.log(`  ⏭️  ${name} (has a recipe)`)
      continue
    }
    const lines = SIM_RECIPES[name].map(l => ({ inventory_item_id: itemIds.get(l.item), qty: l.qty, unit: l.unit, loss_pct: 0 }))
    const check = await validateRecipeLines(db, tenant.id, lines)
    if (!check.ok) {
      console.error(`  ❌ ${name}: ${check.errors.join('; ')}`)
      continue
    }

    const { data: recipe, error: recipeErr } = await db
      .from('cogs_product_recipes')
      .insert({
        tenant_id: tenant.id,
        product_id: productId,
        version: 1,
        effective_from: `${startDate}T00:00:00Z`,
        yield_qty: 1,
        yield_unit: 'each',
        notes: 'Simulated recipe',
      })
      .select('id')
      .single()
    if (recipeErr || !recipe) {
      console.error(`  ❌ ${name}: ${recipeErr?.message}`)
      continue
    }
    const { error: lineErr } = await db
      .from('cogs_product_recipe_lines')
      .insert(check.lines.map(l => ({ ...l, tenant_id: tenant.id, recipe_id: recipe.id })))
    if (lineErr) {
      await db.from('cogs_product_recipes').delete().eq('id', recipe.id)
      console.error(`  ❌ ${name} lines: ${lineErr.message}`)
      continue
    }
    console.log(`  ✅ ${name} (${check.lines.length} ingredients)`)
    created++
  }
  console.log(`✅ ${created} recipes created`)
}

main().catch(err => {
  console.error('💥 Failed:', err instanceof Error ? err.message : err)
  process.exit(1)
})
