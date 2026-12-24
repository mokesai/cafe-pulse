import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { requireAdminAuth, isAdminAuthSuccess } from '@/lib/admin/middleware'
import { getCurrentTenantId } from '@/lib/tenant/context'
import { auditCogs, rejectForeignRefs } from '@/lib/cogs/tenant-refs'

function normalizeText(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function parseIsoDate(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date.toISOString()
}

function parseNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN
  if (!Number.isFinite(n)) return null
  return n
}

type RecipeLineInput = {
  inventory_item_id: string
  qty: number
  unit: string
  loss_pct?: number
}

type RecipeLineCandidate = Record<string, unknown>

export async function GET(request: NextRequest) {
  const authResult = await requireAdminAuth(request)
  if (!isAdminAuthSuccess(authResult)) return authResult

  const tenantId = await getCurrentTenantId()
  const url = new URL(request.url)
  const productId = normalizeText(url.searchParams.get('productId'))

  const supabase = createServiceClient()
  let query = supabase
    .from('cogs_product_recipes')
    .select(`
      id,
      product_id,
      version,
      effective_from,
      effective_to,
      yield_qty,
      yield_unit,
      notes,
      created_at,
      cogs_products(name, square_item_id),
      cogs_product_recipe_lines(id, inventory_item_id, qty, unit, loss_pct, inventory_items(item_name, unit_type))
    `)
    .eq('tenant_id', tenantId)
    .order('effective_from', { ascending: false })

  if (productId) {
    query = query.eq('product_id', productId)
  }

  const { data, error } = await query
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({ recipes: data ?? [] })
}

export async function POST(request: NextRequest) {
  const authResult = await requireAdminAuth(request)
  if (!isAdminAuthSuccess(authResult)) return authResult

  const tenantId = await getCurrentTenantId()

  const body = (await request.json().catch(() => ({}))) as {
    product_id?: unknown
    effective_from?: unknown
    effective_to?: unknown
    yield_qty?: unknown
    yield_unit?: unknown
    notes?: unknown
    lines?: unknown
  }

  const productId = normalizeText(body.product_id)
  const effectiveFrom = parseIsoDate(body.effective_from)
  const effectiveTo = parseIsoDate(body.effective_to)
  const yieldQty = parseNumber(body.yield_qty) ?? 1
  const yieldUnit = normalizeText(body.yield_unit) || 'each'
  const notes = typeof body.notes === 'string' ? body.notes : null

  if (!productId || !effectiveFrom) {
    return NextResponse.json({ error: 'product_id and effective_from are required' }, { status: 400 })
  }
  if (effectiveTo && new Date(effectiveTo) <= new Date(effectiveFrom)) {
    return NextResponse.json({ error: 'effective_to must be after effective_from' }, { status: 400 })
  }
  if (!Number.isFinite(yieldQty) || yieldQty <= 0) {
    return NextResponse.json({ error: 'yield_qty must be > 0' }, { status: 400 })
  }

  const linesRaw = Array.isArray(body.lines) ? body.lines : []
  const lines: RecipeLineInput[] = []
  for (const line of linesRaw) {
    if (!line || typeof line !== 'object') continue
    const candidate = line as RecipeLineCandidate
    const inventoryItemId = normalizeText(candidate.inventory_item_id)
    const qty = parseNumber(candidate.qty)
    const unit = normalizeText(candidate.unit)
    const lossPct = parseNumber(candidate.loss_pct)
    if (!inventoryItemId || !qty || qty <= 0 || !unit) continue
    lines.push({
      inventory_item_id: inventoryItemId,
      qty,
      unit,
      loss_pct: lossPct ?? 0,
    })
  }

  if (lines.length === 0) {
    return NextResponse.json({ error: 'At least one recipe line is required' }, { status: 400 })
  }

  const supabase = createServiceClient()
  const foreign = await rejectForeignRefs(supabase, tenantId, { cogs_products: [productId], inventory_items: lines.map(l => l.inventory_item_id) })
  if (foreign) return foreign

  const { data: recipe, error: recipeError } = await supabase
    .from('cogs_product_recipes')
    .insert([{
      tenant_id: tenantId,
      product_id: productId,
      effective_from: effectiveFrom,
      effective_to: effectiveTo,
      yield_qty: yieldQty,
      yield_unit: yieldUnit,
      notes,
      approved_by: authResult.userId ?? null,
    }])
    .select()
    .single()

  if (recipeError || !recipe) {
    return NextResponse.json({ error: recipeError?.message ?? 'Failed to create recipe' }, { status: 500 })
  }

  const { error: linesError } = await supabase
    .from('cogs_product_recipe_lines')
    .insert(lines.map(line => ({
      tenant_id: tenantId,
      recipe_id: recipe.id,
      inventory_item_id: line.inventory_item_id,
      qty: line.qty,
      unit: line.unit,
      loss_pct: line.loss_pct ?? 0,
    })))

  if (linesError) {
    return NextResponse.json({ error: `Failed to create recipe lines: ${linesError.message}` }, { status: 500 })
  }

  auditCogs('cogs.product_recipe.create', tenantId, authResult.userId, { recipe_id: recipe.id, product_id: productId, line_count: lines.length })
  return NextResponse.json({ recipeId: recipe.id })
}
