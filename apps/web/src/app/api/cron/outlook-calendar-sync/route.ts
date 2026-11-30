import { type NextRequest, NextResponse } from 'next/server'
import { createServiceCaller } from '@/lib/api-caller'

/**
 * Cron: snapshot the work calendar (−14d…+90d) for instant availability answers.
 * Run every 5 minutes (see deploy/crontab.example).
 * Optional: Authorization: Bearer <CRON_SECRET>.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return run(request)
}
export async function POST(request: NextRequest): Promise<NextResponse> {
  return run(request)
}

async function run(request: NextRequest): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET
  if (secret) {
    const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
    if (token !== secret) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const caller = await createServiceCaller()
    const result = await caller.connectors.syncCalendar({})
    return NextResponse.json({ ok: true, ...result })
  } catch (err) {
    // A disconnected/needs-login connector is expected sometimes — don't 500 loudly.
    console.error('[cron/outlook-calendar-sync]', err)
    return NextResponse.json({ ok: false, error: String(err) }, { status: 200 })
  }
}
