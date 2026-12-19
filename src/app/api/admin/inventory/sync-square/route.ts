import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { getCurrentTenantId } from '@/lib/tenant/context'
import { getTenantSquareConfig } from '@/lib/square/config'
import { requireAdminAuth, isAdminAuthSuccess } from '@/lib/admin/middleware'
import { linkInventoryToSquare } from '@/lib/square/inventory-links'

/**
 * Manual "Sync from Square" (MOK-255).
 *
 * Links the current tenant's inventory rows to their Square item and variation.
 * It no longer creates inventory rows from the Square catalog: those were
 * created with guessed suppliers and stock. It never changes names, stock or
 * suppliers.
 */
interface SquareSyncRequest {
  dryRun?: boolean
}

export async function POST(request: NextRequest) {
  try {
    const authResult = await requireAdminAuth(request)
    if (!isAdminAuthSuccess(authResult)) return authResult

    const body: SquareSyncRequest = await request.json().catch(() => ({}))
    const dryRun = body.dryRun || false

    const tenantId = await getCurrentTenantId()
    const squareConfig = await getTenantSquareConfig(tenantId)
    if (!squareConfig) {
      return NextResponse.json({ error: 'Square not configured' }, { status: 503 })
    }

    const result = await linkInventoryToSquare(createServiceClient(), tenantId, squareConfig, { dryRun })

    console.log(JSON.stringify({
      tag: 'audit',
      action: 'inventory.square_link',
      tenant_id: tenantId,
      actor_id: authResult.user.id,
      dry_run: dryRun,
      checked: result.checked,
      linked: result.linked,
      item_only: result.itemOnly,
      not_found: result.notFound.length,
    }))

    return NextResponse.json({
      success: true,
      message: `Square link ${dryRun ? 'preview' : 'completed'}: ${result.linked} linked, ${result.itemOnly} need a variation, ${result.notFound.length} Square id(s) not found`,
      summary: result,
    })
  } catch (error) {
    console.error('Square catalog sync error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Unknown error occurred', success: false },
      { status: 500 }
    )
  }
}

export async function GET() {
  return NextResponse.json({
    message: 'Square catalog link API endpoint',
    methods: ['POST'],
    requiredFields: [],
    optionalFields: ['dryRun'],
    description:
      'Links inventory rows to their Square item and variation ids. Never creates, renames or deletes inventory rows.',
  })
}
