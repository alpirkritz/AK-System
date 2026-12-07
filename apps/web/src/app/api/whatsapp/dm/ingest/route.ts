import { type NextRequest, NextResponse } from 'next/server'
import { verifyWhatsAppBridgeAuth } from '@/lib/whatsapp-bot'
import { getDb } from '@ak-system/database'
import { ingestDmMessages, type DmIngestMessage, markSourceFailed, markSourceOk } from '@ak-system/api'
import { scheduleDmLiveScan } from '@/lib/whatsapp-live-scan'

/**
 * POST /api/whatsapp/dm/ingest — 1:1 messages from the bridge for allowlisted people.
 * The allowlist is re-checked here; messages from people with capture off, or older than the
 * moment capture was switched on, are dropped. No replies. Live messages also schedule a debounced
 * commitment scan of that chat (lib/whatsapp-live-scan); history-sync messages (`historySync: true`)
 * are stored the same way but never trigger it.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!verifyWhatsAppBridgeAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  let body: { messages?: DmIngestMessage[] }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const messages = Array.isArray(body.messages) ? body.messages : []
  if (messages.length === 0) {
    return NextResponse.json({ error: 'messages are required' }, { status: 400 })
  }
  try {
    // Fresh messages (not history, not backfill) schedule a scan of that chat after a short quiet
    // period. Nothing here waits for it: the bridge gets its ack as soon as the rows are stored.
    const result = await ingestDmMessages(getDb(), messages, { onLivePeople: scheduleDmLiveScan })
    await markSourceOk(getDb(), 'whatsapp')
    return NextResponse.json({ ok: true, ...result })
  } catch (err) {
    console.error('[whatsapp/dm/ingest]', err)
    await markSourceFailed(getDb(), 'whatsapp', err instanceof Error ? err.message : 'sync failed')
    return NextResponse.json({ error: 'Insert failed' }, { status: 500 })
  }
}
