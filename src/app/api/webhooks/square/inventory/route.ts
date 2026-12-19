import { NextRequest, NextResponse } from 'next/server'

import { INVENTORY_EVENT } from '@/lib/square/webhooks/queue'
import { receiveSquareWebhook } from '@/lib/square/webhooks/receive'

// Kept for existing Square subscriptions; new ones use /api/webhooks/square
// with both events (MOK-104).
// The response goes out within a second; this covers the sync that runs
// after it (MOK-106). Vercel Hobby allows up to 300s.
export const maxDuration = 300

const PATH = '/api/webhooks/square/inventory'

export async function POST(request: NextRequest) {
  return receiveSquareWebhook(request, { path: PATH, eventTypes: [INVENTORY_EVENT] })
}

export async function GET() {
  return NextResponse.json({
    message: 'Square inventory webhook endpoint',
    methods: ['POST'],
    description: 'Receives inventory.count.updated events from Square',
    processing: 'Events are verified, queued and processed in the background (MOK-106)',
    webhook_url: `${(process.env.NEXT_PUBLIC_SITE_URL ?? '').replace(/\/+$/, '')}${PATH}`,
  })
}
