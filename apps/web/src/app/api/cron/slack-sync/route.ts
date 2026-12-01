import { type NextRequest, NextResponse } from 'next/server'
import { getDb } from '@ak-system/database'
import { runAndRecordSlackSync } from '@ak-system/api'

/**
 * Cron (every 15 min): pull Slack through Alpir's web session on EC2 — every DM, group DM and
 * watched channel since its cursor. docs/specs/slack-ec2-sync-whatsapp-parity.md
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return run(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return run(request)
}

/** One run at a time; a slow first backfill must not overlap the next tick. */
let running: Promise<unknown> | null = null

async function run(request: NextRequest): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET
  if (secret) {
    const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
    if (token !== secret) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (running) return NextResponse.json({ ok: true, skipped: 'already-running' })
  const job = runAndRecordSlackSync(getDb())
  running = job
  try {
    const result = await job
    if ('error' in result) return NextResponse.json({ ok: false, error: result.error }, { status: 500 })
    return NextResponse.json({ ok: true, ...result, errors: result.errors.slice(0, 5) })
  } finally {
    running = null
  }
}
