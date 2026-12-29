import { NextRequest, NextResponse } from 'next/server'
import { requireAdminAuth, isAdminAuthSuccess } from '@/lib/admin/middleware'
import { createServiceClient } from '@/lib/supabase/server'
import { getCurrentTenantId } from '@/lib/tenant/context'
import { apiError, unexpectedError } from '@/lib/api/errors'
import { parseAddSingleUnitInput } from '@/lib/inventory/add-single-unit'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type AddSingleUnitResult = {
  pack_item_id: string
  single_item_id: string
  pack_size: number
  box_price: number
  piece_cost: number
  boxes_moved: number
  single_stock: number
}

/**
 * POST /api/admin/inventory/[id]/add-single-unit (MOK-260)
 *
 * Turns a box-counted inventory row into a pack pair: the row becomes the pack row (pack_size =
 * pieces per box, stock 0) and a new single row (pack_size 1, same Square ids, cost per piece)
 * gets the stock in pieces. All in one transaction, in the add_single_unit_row database function.
 *
 * Body: { pack_size?, single_name, minimum_threshold?, reorder_point? }
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const authResult = await requireAdminAuth(request)
    if (!isAdminAuthSuccess(authResult)) return authResult

    const { id } = await params
    const itemId = typeof id === 'string' ? id.trim() : ''
    if (!UUID_RE.test(itemId)) return apiError('Unknown inventory item.', 404, 'NOT_FOUND')

    const input = parseAddSingleUnitInput(await request.json().catch(() => ({})))
    if ('error' in input) return apiError(input.error, 400, 'INVALID_INPUT')

    const tenantId = await getCurrentTenantId()
    const supabase = createServiceClient()

    const { data, error } = await supabase.rpc('add_single_unit_row', {
      p_tenant_id: tenantId,
      p_item_id: itemId,
      p_pack_size: input.pack_size,
      p_single_name: input.single_name,
      p_minimum_threshold: input.minimum_threshold,
      p_reorder_point: input.reorder_point,
      p_actor_id: authResult.userId,
    })

    if (error) {
      // The function's own messages are written for the operator; drop its name prefix.
      const message = (error.message || '').replace(/^add_single_unit_row:\s*/, '')
      switch (error.code) {
        case 'P0002': // no_data_found: not this tenant's row, or archived
          return apiError('Unknown inventory item.', 404, 'NOT_FOUND')
        case '23505': // unique_violation: already has a pack-pair row
          return apiError(message || 'This item already has a pack-pair row.', 409, 'ALREADY_PAIRED')
        case '23514': // check_violation: bad pieces per box, name or low-stock levels
          return apiError(message || 'Check the values entered.', 400, 'INVALID_INPUT')
        default:
          return unexpectedError('add a single-unit row', error)
      }
    }

    const result = data as AddSingleUnitResult

    console.log(JSON.stringify({
      tag: 'audit',
      action: 'inventory.add_single_unit_row',
      tenant_id: tenantId,
      actor_id: authResult.userId,
      inventory_item_id: result.pack_item_id,
      single_item_id: result.single_item_id,
      pack_size: result.pack_size,
      boxes_moved: result.boxes_moved,
      single_stock: result.single_stock,
    }))

    return NextResponse.json({ success: true, ...result })
  } catch (error) {
    return unexpectedError('add a single-unit row', error)
  }
}
