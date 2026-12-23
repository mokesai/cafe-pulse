import { NextRequest, NextResponse } from 'next/server'
import { requireAdminAuth, isAdminAuthSuccess } from '@/lib/admin/middleware'
import { createServiceClient } from '@/lib/supabase/server'
import { getCurrentTenantId } from '@/lib/tenant/context'
import { loadMargins } from '@/lib/cogs/margins'

// MOK-184: margin per sellable (Square menu price − base recipe cost), flagged when the
// item's COGS% is above the tenant target. Owner/admin only; scoped to the caller's tenant.
export async function GET(request: NextRequest) {
  const authResult = await requireAdminAuth(request)
  if (!isAdminAuthSuccess(authResult)) return authResult

  try {
    const tenantId = await getCurrentTenantId()
    const report = await loadMargins(createServiceClient(), tenantId)
    return NextResponse.json({ success: true, data: report })
  } catch (error) {
    console.error('Failed to load margins:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to load margins' },
      { status: 500 },
    )
  }
}
