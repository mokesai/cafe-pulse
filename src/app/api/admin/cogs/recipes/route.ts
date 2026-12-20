/**
 * GET /api/admin/cogs/recipes — recipe coverage and the AI estimate review queue (MOK-180).
 *
 * Returns, for the caller's tenant:
 * - products: every active product with its recipe status
 *     recipe  — has an approved recipe in effect now
 *     pending — no recipe, an AI estimate is waiting for review
 *     stocked — sold as a stocked item (its variation is linked to a non-prepared inventory row),
 *               so the sale takes stock directly and no recipe is needed
 *     missing — needs a recipe
 *   plus units sold in the last 90 days, so the busiest gaps can be filled first;
 * - coverage: products and units sold that have a recipe, out of those that need one;
 * - estimates: pending estimates with their lines;
 * - ingredients: live single inventory rows a recipe line can use.
 */
import { NextRequest, NextResponse } from 'next/server'
import { requireAdminAuth, isAdminAuthSuccess } from '@/lib/admin/middleware'
import { createServiceClient } from '@/lib/supabase/server'
import { getCurrentTenantId } from '@/lib/tenant/context'
import { recipeIngredientRows } from '@/lib/cogs/ingredient-candidates'

export const dynamic = 'force-dynamic'

type Status = 'recipe' | 'pending' | 'stocked' | 'missing'

const SALES_WINDOW_DAYS = 90
const PAGE = 1000

export async function GET(request: NextRequest) {
  const authResult = await requireAdminAuth(request)
  if (!isAdminAuthSuccess(authResult)) return authResult

  try {
    const tenantId = await getCurrentTenantId()
    const supabase = createServiceClient()
    const now = new Date()
    const nowIso = now.toISOString()

    const [productsRes, sellablesRes, recipesRes, estimatesRes, inventoryRes] = await Promise.all([
      supabase.from('cogs_products').select('id, name, category, square_item_id').eq('tenant_id', tenantId).eq('is_active', true),
      supabase.from('cogs_sellables').select('id, product_id, square_variation_id').eq('tenant_id', tenantId).eq('is_active', true),
      supabase
        .from('cogs_product_recipes')
        .select('id, product_id, effective_from, effective_to')
        .eq('tenant_id', tenantId)
        .lte('effective_from', nowIso),
      supabase
        .from('ai_recipe_estimates')
        .select('id, product_id, product_name, estimated_ingredients, ai_model, ai_confidence, ai_reasoning, review_status, generated_at')
        .eq('tenant_id', tenantId)
        .in('review_status', ['pending', 'edited']),
      supabase
        .from('inventory_items')
        .select('id, item_name, unit_type, unit_cost, item_type, pack_size, square_item_id, square_variation_id, content_qty, content_unit')
        .eq('tenant_id', tenantId)
        .is('deleted_at', null)
        .order('item_name'),
    ])
    for (const r of [productsRes, sellablesRes, recipesRes, estimatesRes, inventoryRes]) {
      if (r.error) return NextResponse.json({ error: r.error.message }, { status: 500 })
    }

    // Units sold per Square variation over the window.
    const since = new Date(now.getTime() - SALES_WINDOW_DAYS * 86_400_000).toISOString()
    const soldByVariation = new Map<string, number>()
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from('sales_transaction_items')
        .select('square_catalog_object_id, quantity, variation:metadata->>variation_id')
        .eq('tenant_id', tenantId)
        .gte('created_at', since)
        .order('id')
        .range(from, from + PAGE - 1)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      for (const row of data ?? []) {
        const key = (row.variation as string | null) || row.square_catalog_object_id
        soldByVariation.set(key, (soldByVariation.get(key) ?? 0) + Number(row.quantity ?? 0))
      }
      if (!data || data.length < PAGE) break
    }

    const inventory = inventoryRes.data ?? []
    const stockedIds = new Set<string>()
    for (const item of inventory) {
      if (item.item_type === 'prepared') continue
      if (item.square_variation_id) stockedIds.add(item.square_variation_id)
      else if (item.square_item_id) stockedIds.add(item.square_item_id)
    }

    const variationsByProduct = new Map<string, string[]>()
    for (const s of sellablesRes.data ?? []) {
      const list = variationsByProduct.get(s.product_id) ?? []
      list.push(s.square_variation_id)
      variationsByProduct.set(s.product_id, list)
    }

    const currentRecipe = new Map<string, string>()
    for (const r of recipesRes.data ?? []) {
      if (r.effective_to && new Date(r.effective_to) <= now) continue
      currentRecipe.set(r.product_id, r.id)
    }
    const pendingByProduct = new Map<string, string>()
    for (const e of estimatesRes.data ?? []) {
      if (e.product_id) pendingByProduct.set(e.product_id, e.id)
    }

    const products = (productsRes.data ?? []).map(p => {
      const variations = variationsByProduct.get(p.id) ?? []
      const sold90d = variations.reduce((sum, v) => sum + (soldByVariation.get(v) ?? 0), 0)
      const stocked = variations.length > 0 && variations.every(v => stockedIds.has(v))
      const status: Status = currentRecipe.has(p.id)
        ? 'recipe'
        : stocked
          ? 'stocked'
          : pendingByProduct.has(p.id)
            ? 'pending'
            : 'missing'
      return {
        id: p.id,
        name: p.name,
        category: p.category,
        status,
        recipe_id: currentRecipe.get(p.id) ?? null,
        estimate_id: pendingByProduct.get(p.id) ?? null,
        sold_90d: sold90d,
      }
    })
    products.sort((a, b) => b.sold_90d - a.sold_90d || a.name.localeCompare(b.name))

    const needing = products.filter(p => p.status !== 'stocked')
    const covered = needing.filter(p => p.status === 'recipe')
    const soldNeeding = needing.reduce((s, p) => s + p.sold_90d, 0)
    const soldCovered = covered.reduce((s, p) => s + p.sold_90d, 0)
    const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null)

    const ingredients = recipeIngredientRows(inventory)
      .map(i => ({
        id: i.id,
        item_name: i.item_name,
        unit_type: i.unit_type,
        unit_cost: Number(i.unit_cost ?? 0),
        content_qty: i.content_qty !== null ? Number(i.content_qty) : null,
        content_unit: i.content_unit,
      }))

    return NextResponse.json({
      products,
      coverage: {
        products_needing_recipe: needing.length,
        products_with_recipe: covered.length,
        products_pct: pct(covered.length, needing.length),
        units_sold_90d_needing_recipe: soldNeeding,
        units_sold_90d_with_recipe: soldCovered,
        units_sold_pct: pct(soldCovered, soldNeeding),
        stocked_products: products.length - needing.length,
      },
      estimates: estimatesRes.data ?? [],
      ingredients,
    })
  } catch (err) {
    console.error('[cogs/recipes] Unexpected error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
