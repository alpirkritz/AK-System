import { type NextRequest, NextResponse } from 'next/server'
import { getDb, whatsappMessages, slackMessages, lt, and, eq } from '@ak-system/database'
import { pruneEpisodes, runDmRetention } from '@ak-system/api'

const DEFAULT_RETENTION_DAYS = 30
const DEFAULT_DM_RETENTION_DAYS = 90

function resolveDays(name: string, fallback: number): number {
  const raw = process.env[name]?.trim()
  const n = raw ? Number(raw) : NaN
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/**
 * Cron: daily WhatsApp retention. Group messages are deleted after 30 days
 * (WHATSAPP_MESSAGE_RETENTION_DAYS); 1:1 messages keep their row but the text becomes
 * `[expired]` after 90 days (WHATSAPP_DM_RETENTION_DAYS). Pinned messages are kept in both.
 * Slack messages are deleted after 30 days too (SLACK_MESSAGE_RETENTION_DAYS).
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return runRetention(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return runRetention(request)
}

async function runRetention(request: NextRequest): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET
  if (secret) {
    const auth = request.headers.get('authorization')
    const token = auth?.replace(/^Bearer\s+/i, '')
    if (token !== secret) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
  }

  const retentionDays = resolveDays('WHATSAPP_MESSAGE_RETENTION_DAYS', DEFAULT_RETENTION_DAYS)
  const dmRetentionDays = resolveDays('WHATSAPP_DM_RETENTION_DAYS', DEFAULT_DM_RETENTION_DAYS)
  const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000

  try {
    const db = getDb()
    await db.delete(whatsappMessages).where(and(lt(whatsappMessages.ts, cutoffMs), eq(whatsappMessages.pinned, false)))
    const dmExpired = await runDmRetention(db, dmRetentionDays)
    // Slack messages share the 30-day window (slack-ec2-sync-whatsapp-parity).
    const slackDays = resolveDays('SLACK_MESSAGE_RETENTION_DAYS', DEFAULT_RETENTION_DAYS)
    await db.delete(slackMessages).where(lt(slackMessages.ts, Date.now() - slackDays * 86_400_000))
    // Agent episodes share this daily housekeeping run (agent-episodes: 14-day retention).
    await pruneEpisodes(db).catch((err) => console.warn('[cron/whatsapp-message-retention] episode prune failed', err))
    return NextResponse.json({ ok: true, retentionDays, cutoffMs, dmRetentionDays, dmExpired })
  } catch (err) {
    console.error('[cron/whatsapp-message-retention]', err)
    const msg = err instanceof Error ? err.message : 'Retention failed'
    return NextResponse.json({ ok: false, error: msg }, { status: 500 })
  }
}
