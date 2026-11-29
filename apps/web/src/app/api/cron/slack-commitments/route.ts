import { type NextRequest, NextResponse } from 'next/server'
import { getDb } from '@ak-system/database'
import { buildCommitmentNotification, freshCommitments } from '@ak-system/api'
import { getSlackCronStatus, runSlackCron } from '@ak-system/api/services/slack-cron'
import { createNotification } from '@/lib/notification-store'
import { hasPositiveCount, reindexHarnessScopes } from '@/lib/harness-incremental'

/**
 * Cron: every 10 minutes, propose commitments from new messages in enabled Slack channels.
 * Mirrors /api/cron/whatsapp-group-commitments. Does not write back to Slack.
 * Optional: Authorization: Bearer <CRON_SECRET>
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
    if (token !== secret) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
  }
  try {
    const db = getDb()
    if (!(await getSlackCronStatus(db)).enabled) {
      return NextResponse.json({ ok: true, skipped: 'disabled' })
    }
    const { result: run, scan } = await runSlackCron(db)
    if (!scan) {
      return NextResponse.json({ ok: false, error: run.errors.join('; ') || 'Slack scan failed', digests: run.digests }, { status: 500 })
    }
    const result = scan
    const fresh = freshCommitments(result.proposed)
    if (fresh.length > 0) {
      const { title, body } = buildCommitmentNotification(fresh)
      await createNotification({ title, body, url: '/commitments', type: 'system' })
    }
    await reindexHarnessScopes(['commitments'], hasPositiveCount(result))
    return NextResponse.json({ ok: true, ...result, digests: run.digests, errors: run.errors })
  } catch (err) {
    console.error('[cron/slack-commitments]', err)
    const msg = err instanceof Error ? err.message : 'Slack commitment scan failed'
    return NextResponse.json({ ok: false, error: msg }, { status: 500 })
  }
}
