import { type NextRequest, NextResponse } from 'next/server'
import { createServiceCaller } from '@/lib/api-caller'
import { cronAuthorized, pushBehavioralInsights, pushHarnessInsights } from '@/lib/harness-push'

/**
 * Cron (hourly): run the detectors over the incrementally-indexed world model and push.
 * Only drafts whose facts changed are re-phrased by Gemini (spec: harness-world-state-header).
 *
 * Optional: Authorization: Bearer <CRON_SECRET>
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return run(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return run(request)
}

async function run(request: NextRequest): Promise<NextResponse> {
  if (!cronAuthorized(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const caller = await createServiceCaller()
    const reasoned = await caller.harness.runReasoner({ phraseChangedOnly: true, trigger: 'cron_hourly' })
    // Another run holds the lock: it will push what it finds. Pushing here would race it.
    if (reasoned.status === 'skipped_locked') return NextResponse.json({ ok: true, skipped: 'locked' })
    const pushed = await pushHarnessInsights()
    const behavioral = await pushBehavioralInsights().catch((err) => {
      console.error('[cron] behavioral push failed', err)
      return { sent: 0 }
    })
    if (reasoned.runId) {
      await caller.harness
        .recordPushed({ runId: reasoned.runId, pushed: pushed.sent + behavioral.sent, error: pushed.failed })
        .catch((err) => console.warn('[cron/harness-reason] push record failed', err))
    }
    return NextResponse.json({
      ok: true,
      insights: reasoned.count,
      created: reasoned.created,
      reopened: reasoned.reopened,
      retired: reasoned.retired,
      status: reasoned.status,
      failedDetectors: reasoned.failed,
      sent: pushed.sent,
      behavioralSent: behavioral.sent,
      mode: pushed.mode,
      ...(pushed.held ? { held: pushed.held } : {}),
      ...(pushed.failed ? { pushFailed: pushed.failed } : {}),
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'harness reason failed'
    console.error('[cron/harness-reason]', message)
    return NextResponse.json({ ok: false, error: message }, { status: 500 })
  }
}
