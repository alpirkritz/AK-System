import { type NextRequest, NextResponse } from 'next/server'
import {
  createLiveGcpCostListRows,
  GCP_COST_NOTIFICATION_TYPE_ID,
  getSchedulablePreference,
  isBridgeConfigured,
  localTodayIso,
  markNotificationSent,
  resolveGcpCostGroupJid,
  resolveNotificationChannels,
  runGcpCostWatch,
  sendBridgeGroupText,
  wasNotificationSentToday,
} from '@ak-system/api'
import { pushAssistantMessage } from '@/lib/push-notifications'

const TIMEZONE = process.env.TIMEZONE || 'Asia/Jerusalem'

/**
 * Cron: daily GCP cost digest (yesterday) with a 🔴 line on anomalies. See docs/specs/gcp-cost-watch.md.
 * Cron runs it at 07:30 UTC (+ a retry at 08:30); the once-a-day guard makes the retry a no-op.
 * `?dry=1` evaluates and returns the message without sending; `?force=1` ignores the once-a-day guard.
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
    if (token !== secret) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const params = request.nextUrl.searchParams
  const dryRun = params.get('dry') === '1'
  const force = params.get('force') === '1'

  const result = await runGcpCostWatch(
    {
      listRows: createLiveGcpCostListRows(),
      today: () => localTodayIso(TIMEZONE),
      wasSentToday: async () => {
        const pref = await getSchedulablePreference(GCP_COST_NOTIFICATION_TYPE_ID)
        return wasNotificationSentToday(pref.lastSentAt, TIMEZONE)
      },
      markSent: () => markNotificationSent(GCP_COST_NOTIFICATION_TYPE_ID),
      notify: async (text, ev) => {
        // 1. The digest goes to the WhatsApp group. A failure throws, so nothing is marked sent and the
        //    retry run tries again (before anything was pushed, so no duplicate in-app notification).
        const channels = await resolveNotificationChannels(GCP_COST_NOTIFICATION_TYPE_ID)
        if (channels.enabled && channels.whatsapp) {
          if (!isBridgeConfigured()) throw new Error('WhatsApp bridge not configured')
          const sent = await sendBridgeGroupText(resolveGcpCostGroupJid(), text)
          if (!sent.ok) throw new Error(`WhatsApp group send failed: ${sent.error ?? 'unknown'}`)
        }
        // 2. Push / in-app notification for Alpir. whatsapp:false — the group send above is the WhatsApp
        //    delivery; never fall back to the self-chat. A push error must not trigger a second group send.
        try {
          await pushAssistantMessage(text, 'cron', {
            title: ev.flags.length ? '🔴 עלויות GCP' : 'עלויות GCP',
            url: '/notifications',
            typeId: GCP_COST_NOTIFICATION_TYPE_ID,
            whatsapp: false,
          })
        } catch (err) {
          console.error('[cron/gcp-cost-watch] push failed after group send', err)
        }
      },
    },
    { dryRun, force },
  )

  if (!result.ok) {
    console.error('[cron/gcp-cost-watch]', result.error)
    return NextResponse.json({ error: result.error }, { status: 500 })
  }
  return NextResponse.json(result)
}
