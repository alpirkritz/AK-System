import { type NextRequest, NextResponse } from 'next/server'
import { createServiceCaller } from '@/lib/api-caller'

/**
 * Receive a captured Playwright storage_state (raw, over HTTPS) and store it
 * encrypted per provider. Called once by the local capture script after login.
 * Requires Authorization: Bearer <CRON_SECRET>. The raw state is TLS-only in
 * transit and encrypted (AES-256-GCM) at rest.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET
  if (secret) {
    const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
    if (token !== secret) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  let body: { state?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'invalid JSON body' }, { status: 400 })
  }
  if (!body?.state || typeof body.state !== 'object') {
    return NextResponse.json({ error: 'missing state' }, { status: 400 })
  }
  try {
    const caller = await createServiceCaller()
    await caller.connectors.importState({ state: body.state })
    const status = await caller.connectors.status()
    return NextResponse.json({ ok: true, status })
  } catch (err) {
    console.error('[connectors/import-state]', err)
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 })
  }
}
