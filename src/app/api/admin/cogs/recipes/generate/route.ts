/**
 * POST /api/admin/cogs/recipes/generate
 *
 * Accepts { product_ids: string[] } — Square product IDs (cogs_products.id)
 * Calls ai-recipe-service to generate recipe estimates.
 * Stores results in ai_recipe_estimates table.
 * Returns estimates.
 *
 * IMPORTANT: Does NOT create cogs_product_recipes rows (AC-19).
 * Human must approve via POST /api/admin/cogs/recipes/[id]/approve.
 *
 * FR-17, AC-19
 */

import { NextRequest, NextResponse } from 'next/server'
import { requireAdminAuth, isAdminAuthSuccess } from '@/lib/admin/middleware'
import { createServiceClient } from '@/lib/supabase/server'
import { getCurrentTenantId } from '@/lib/tenant/context'
import {
  generateRecipeEstimates,
  type SquareProductInput,
  type InventoryItemCandidate,
} from '@/lib/cogs/ai-recipe-service'
import { recipeIngredientRows } from '@/lib/cogs/ingredient-candidates'

function isStringArray(val: unknown): val is string[] {
  return Array.isArray(val) && val.every(v => typeof v === 'string')
}

/** Most products one request may estimate; each is one AI call (~5-20 s). */
const MAX_PRODUCTS_PER_REQUEST = 10
export const maxDuration = 300

export async function POST(request: NextRequest) {
  try {
    const authResult = await requireAdminAuth(request)
    if (!isAdminAuthSuccess(authResult)) return authResult
    const { userId } = authResult

    const tenantId = await getCurrentTenantId()
    const supabase = createServiceClient()

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
    }

    const { product_ids, force } = body as { product_ids?: unknown; force?: unknown }
    if (!isStringArray(product_ids) || product_ids.length === 0) {
      return NextResponse.json(
        { error: 'product_ids must be a non-empty array of strings' },
        { status: 400 }
      )
    }

    if (product_ids.length > MAX_PRODUCTS_PER_REQUEST) {
      return NextResponse.json(
        { error: `Estimate at most ${MAX_PRODUCTS_PER_REQUEST} products at a time.` },
        { status: 400 }
      )
    }

    const { data: products, error: productsError } = await supabase
      .from('cogs_products')
      .select('id, square_item_id, name, category')
      .eq('tenant_id', tenantId)
      .in('id', product_ids)

    if (productsError) {
      return NextResponse.json({ error: productsError.message }, { status: 500 })
    }

    if (!products || products.length === 0) {
      return NextResponse.json(
        { error: 'No matching products found for the provided product_ids' },
        { status: 404 }
      )
    }

    // Skip products that already have an approved recipe, unless asked to re-estimate them.
    const { data: withRecipe, error: recipeError } = await supabase
      .from('cogs_product_recipes')
      .select('product_id')
      .eq('tenant_id', tenantId)
      .in('product_id', products.map(p => p.id))
    if (recipeError) {
      return NextResponse.json({ error: recipeError.message }, { status: 500 })
    }
    const hasRecipe = new Set((withRecipe ?? []).map(r => r.product_id as string))
    const toEstimate = force === true ? products : products.filter(p => !hasRecipe.has(p.id as string))
    const skipped = products.filter(p => !toEstimate.includes(p)).map(p => ({ id: p.id, name: p.name, reason: 'has_recipe' }))

    if (toEstimate.length === 0) {
      return NextResponse.json({ success: true, data: [], generated_count: 0, skipped })
    }

    // Ingredient candidates: live rows; a pack row only when it has no single row.
    const { data: inventoryItems, error: inventoryError } = await supabase
      .from('inventory_items')
      .select('id, item_name, unit_type, unit_cost, is_ingredient, item_type, pack_size, square_item_id, square_variation_id, content_qty, content_unit')
      .eq('tenant_id', tenantId)
      .is('deleted_at', null)
      .order('item_name', { ascending: true })

    if (inventoryError) {
      return NextResponse.json({ error: inventoryError.message }, { status: 500 })
    }

    const candidates: InventoryItemCandidate[] = recipeIngredientRows(inventoryItems ?? [])
      .map(item => ({
        id: item.id as string,
        item_name: item.item_name as string,
        unit_type: (item.unit_type as string) || 'each',
        unit_cost: Number(item.unit_cost ?? 0),
        is_ingredient: Boolean(item.is_ingredient) || item.item_type === 'ingredient',
        content_qty: item.content_qty !== null && item.content_qty !== undefined ? Number(item.content_qty) : null,
        content_unit: (item.content_unit as string | null) ?? null,
      }))

    const productInputs: SquareProductInput[] = toEstimate.map(p => ({
      id: p.id as string,
      square_item_id: p.square_item_id as string,
      name: p.name as string,
      category: p.category as string | null,
    }))

    // Generate AI estimates (no DB writes to cogs_product_recipes — AC-19)
    const aiResults = await generateRecipeEstimates(productInputs, candidates)
    const squareIdByProduct = new Map(toEstimate.map(p => [p.id as string, p.square_item_id as string]))

    const upsertRows = aiResults.map(result => ({
      tenant_id: tenantId,
      product_id: result.product_id,
      square_product_id: squareIdByProduct.get(result.product_id) ?? result.product_id,
      product_name: result.product_name,
      estimated_ingredients: result.estimates.map(e => ({
        inventory_item_id: e.inventory_item_id,
        item_name: e.item_name,
        quantity: e.quantity,
        unit: e.unit,
        confidence: e.confidence,
        notes: e.notes,
      })),
      ai_model: result.ai_model,
      ai_confidence: result.overall_confidence,
      ai_reasoning: result.ai_reasoning ?? null,
      review_status: 'pending',
      reviewed_by: null,
      reviewed_at: null,
      review_notes: null,
      approved_ingredients: null,
      promoted_recipe_id: null,
      generated_at: new Date().toISOString(),
    }))

    const { data: savedEstimates, error: upsertError } = await supabase
      .from('ai_recipe_estimates')
      .upsert(upsertRows, {
        onConflict: 'tenant_id,square_product_id',
        ignoreDuplicates: false,
      })
      .select('id, product_id, square_product_id, product_name, estimated_ingredients, ai_model, ai_confidence, ai_reasoning, review_status, generated_at')

    if (upsertError) {
      return NextResponse.json({ error: upsertError.message }, { status: 500 })
    }

    console.info(JSON.stringify({
      tag: 'audit',
      action: 'cogs.ai_recipe.generate',
      tenant_id: tenantId,
      actor_id: userId,
      product_ids: toEstimate.map(p => p.id),
      estimate_ids: (savedEstimates ?? []).map(e => e.id),
      model: aiResults[0]?.ai_model ?? null,
      confidences: aiResults.map(r => r.overall_confidence),
    }))

    const responseData = (savedEstimates ?? []).map(row => ({
      ...row,
      is_ai_estimated: true,
      estimated_ingredients: ((row.estimated_ingredients as unknown[]) ?? []).map(
        (ing) => ({ ...(ing as object), is_ai_estimated: true })
      ),
    }))

    return NextResponse.json({
      success: true,
      data: responseData,
      generated_count: responseData.length,
      skipped,
    })
  } catch (err) {
    console.error('[cogs/recipes/generate] Unexpected error:', err)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
