import { type NextRequest, NextResponse } from 'next/server'
import { createServiceCaller } from '@/lib/api-caller'

/**
 * Cron: keep the captured SSO sessions (MS 365 + Slack) alive — silent token
 * refresh + heartbeat, no official API. Run every 6h (see deploy/crontab.example).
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
    const results = await caller.connectors.refreshAll()
    const needsLogin = results.filter((r) => r.status === 'needs_login').map((r) => r.provider)
    if (needsLogin.length) console.warn('[cron/connectors-refresh] needs re-login:', needsLogin.join(', '))
    return NextResponse.json({ ok: true, results, needsLogin })
  } catch (err) {
    console.error('[cron/connectors-refresh]', err)
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 })
  }
}
