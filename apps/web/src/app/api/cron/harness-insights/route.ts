import { type NextRequest, NextResponse } from 'next/server'
import { createServiceCaller } from '@/lib/api-caller'
import { cronAuthorized, pushBehavioralInsights, pushHarnessInsights } from '@/lib/harness-push'
import { refreshStaleProjectStandingsSafe } from '@/lib/harness-standing'

/**
 * Cron (every 6 h): full re-index of the world model, full re-phrase, stale project briefs,
 * then push. The hourly `/api/cron/harness-reason` keeps insights fresh in between.
 *
 * Optional: Authorization: Bearer <CRON_SECRET>
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return runHarnessInsights(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return runHarnessInsights(request)
}

async function runHarnessInsights(request: NextRequest): Promise<NextResponse> {
  if (!cronAuthorized(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const caller = await createServiceCaller()
    // Worlds first: project worlds are inferred from tasks/meetings, and the graph respects them.
    await caller.worlds.reresolve().catch((err) => console.warn('[cron/harness-insights] world resolve failed', err))
    // An index failure is reported, not fatal: the detectors read the source tables and must still run.
    let indexError: string | null = null
    const indexed = await caller.harness.syncToGraph({ trigger: 'cron_full' }).catch((err) => {
      indexError = err instanceof Error ? err.message : 'index failed'
      console.error('[cron/harness-insights] index failed', indexError)
      return null
    })
    const standings = await refreshStaleProjectStandingsSafe()
    const reasoned = await caller.harness.runReasoner({ trigger: 'cron_full' })
    const pushed = await pushHarnessInsights()
    const behavioral = await pushBehavioralInsights().catch((err) => {
      console.error('[cron] behavioral push failed', err)
      return { sent: 0 }
    })
    if (reasoned.runId) {
      await caller.harness
        .recordPushed({ runId: reasoned.runId, pushed: pushed.sent + behavioral.sent, error: pushed.failed })
        .catch((err) => console.warn('[cron/harness-insights] push record failed', err))
    }
    return NextResponse.json({
      ok: true,
      indexed: indexed ? { nodes: indexed.nodes, edges: indexed.edges, deferred: indexed.deferred } : null,
      ...(indexError ? { indexError } : {}),
      standings,
      insights: reasoned.count,
      status: reasoned.status,
      failedDetectors: reasoned.failed,
      model: reasoned.model,
      sent: pushed.sent, behavioralSent: behavioral.sent,
      pushed: pushed.sent > 0,
      mode: pushed.mode,
      ...(pushed.held ? { held: pushed.held } : {}),
      ...(pushed.failed ? { pushFailed: pushed.failed } : {}),
      ...(pushed.sent === 0 && !pushed.held && !pushed.failed ? { reason: 'no-new-insights' } : {}),
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'harness insights failed'
    console.error('[cron/harness-insights]', message)
    return NextResponse.json({ ok: false, error: message }, { status: 500 })
  }
}
