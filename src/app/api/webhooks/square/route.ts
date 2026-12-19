import { NextRequest, NextResponse } from 'next/server'

import { CATALOG_EVENT, INVENTORY_EVENT } from '@/lib/square/webhooks/queue'
import { receiveSquareWebhook } from '@/lib/square/webhooks/receive'

// MOK-104: one Square subscription per tenant, for both events, so one
// signature key covers everything. Events are queued by type (MOK-106).
export const maxDuration = 300

const PATH = '/api/webhooks/square'

export async function POST(request: NextRequest) {
  return receiveSquareWebhook(request, { path: PATH, eventTypes: [CATALOG_EVENT, INVENTORY_EVENT] })
}

export async function GET() {
  return NextResponse.json({
    message: 'Square webhook endpoint',
    methods: ['POST'],
    events: [CATALOG_EVENT, INVENTORY_EVENT],
    setup: 'Create one Square subscription with both events pointing here (MOK-104)',
    webhook_url: `${(process.env.NEXT_PUBLIC_SITE_URL ?? '').replace(/\/+$/, '')}${PATH}`,
  })
}
