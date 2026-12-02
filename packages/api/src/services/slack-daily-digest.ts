/**
 * One daily briefing of today's activity in watched Slack conversations — separate from the
 * WhatsApp digest (Alpir, 2026-12-01). Reuses the WhatsApp digest model + renderer under a Slack
 * title and prompt. docs/specs/slack-ec2-sync-whatsapp-parity.md
 */
import { and, asc, gte, inArray, lte, sql } from 'drizzle-orm'
import { chatMessages, slackChannels, slackMembers, slackMessages, type getDb } from '@ak-system/database'
import { resolveWhatsappTimeWindow } from '../lib/whatsapp-time-window'
import { createNotification } from '../lib/notification-store'
import { sendMobilePush } from '../lib/mobile-push'
import { getDefaultTimezone } from '../lib/calendar-dates'
import { resolveNotificationChannels } from './notification-preferences'
import { isBridgeConfigured, sendBridgeText } from './whatsapp-bridge-client'
import { generateDailyDigestModel, type DailyDigestModel } from './whatsapp-insights'
import {
  arrangeDailyDigest,
  digestPushBody,
  formatDigestDateLabel,
  renderDailyDigestMarkdown,
  renderDailyDigestPlain,
  type FollowedDigestGroup,
} from './whatsapp-daily-digest'
import { getSlackSyncStatus } from './slack-ec2-sync'

type Db = ReturnType<typeof getDb>

export const SLACK_DAILY_DIGEST_TYPE = 'slack_daily_digest'
export const SLACK_DIGEST_DISPLAY_NAME = 'סיכום סלאק יומי'
export const SLACK_DIGEST_TITLE = `🟣 ${SLACK_DIGEST_DISPLAY_NAME}`

const KIND_LABEL: Record<string, string> = { channel: 'ערוצים', group_dm: 'קבוצות', dm: 'הודעות פרטיות' }

export const SLACK_DAILY_DIGEST_PROMPT = [
  'אתה עמית לעבודה שמסכם לאלפיר מה היה היום בסלאק של העבודה: ערוצים, קבוצות והודעות פרטיות שבמעקב.',
  'כתוב עברית קצרה וענינית. שמות ערוצים, מוצרים ומונחים מקצועיים נשארים כמו שהם.',
  'חשוב: זה לא סיפור רציף. הפלט חייב להיות מסודר, קל לסריקה, ובדיוק בפורמט הזה (כותרת בין כוכביות, ובולטים עם •):',
  '',
  '*📌 לטפל*',
  '• <מה אלפיר צריך לעשות / לענות / לאשר, במשפט אחד> — <שם השיחה>',
  '',
  '*💬 מה קרה*',
  '*<שם שיחה בדיוק כפי שהוא מופיע>*',
  '• <נקודה אחת קצרה>',
  '• <נקודה אחת קצרה>',
  '',
  'כללים:',
  '- בלוק "לטפל" רק אם יש משהו שאלפיר צריך לעשות: בקשה אליו, שאלה פתוחה אליו, דדליין, אישור, או הודעה פרטית שפנו בה אליו ולא נענתה. אם אין, דלג על הבלוק לגמרי.',
  '- בבלוק "מה קרה": כותרת לכל שיחה פעילה, ומתחתיה עד 3 בולטים. כל בולט משפט אחד של עד 20 מילים. אפשר אימוג׳י אחד בתחילת בולט כשהוא מוסיף משמעות (✅ הוחלט, ⚠️ תקוע או דחוף, 📅 מועד, 🚀 השקה).',
  '- סדר את השיחות מהחשובה ביותר לפחות. דלג על שיחות שהיו בהן רק שיחת חולין או בדיחות.',
  '- שורה ריקה בין בלוקים. בלי פסקאות ארוכות, בלי סיפור, בלי כותרת כללית ובלי תאריך (מוסיפים אותם בנפרד). בסך הכל עד 1800 תווים.',
  '- אל תמציא עובדות ואל תצטט הודעות ארוכות.',
].join('\n')

export interface SlackDigestRunResult {
  ok: boolean
  skipped?: 'no-watched' | 'quiet'
  text: string
  actionCount: number
  error?: string
  notificationId?: string
  title?: string
  pushBody?: string
}

function displayName(c: { kind: string; name: string }): string {
  return c.kind === 'channel' ? `#${c.name}` : c.name
}

/** Today's messages of every watched Slack conversation, in the WhatsApp digest's group shape. */
export async function loadSlackDigestGroups(db: Db, now = new Date()): Promise<FollowedDigestGroup[]> {
  const channels = await db
    .select({ channelId: slackChannels.channelId, name: slackChannels.name, kind: slackChannels.kind, priority: slackChannels.priority })
    .from(slackChannels)
    .where(sql`${slackChannels.enabled} = 1`)
  if (channels.length === 0) return []

  const range = resolveWhatsappTimeWindow({ window: 'today' }, now.getTime())
  const selfIds = new Set(
    (await db.select({ userId: slackMembers.userId }).from(slackMembers).where(sql`${slackMembers.isSelf} = 1`)).map((r) => r.userId),
  )
  const rows = await db
    .select({ channelId: slackMessages.channelId, userId: slackMessages.userId, userName: slackMessages.userName, text: slackMessages.text, ts: slackMessages.ts })
    .from(slackMessages)
    .where(
      and(
        inArray(slackMessages.channelId, channels.map((c) => c.channelId)),
        gte(slackMessages.ts, range.sinceMs),
        lte(slackMessages.ts, range.untilMs),
        sql`${slackMessages.deleted} = 0`,
      ),
    )
    .orderBy(asc(slackMessages.ts))

  const byChannel = new Map<string, FollowedDigestGroup['messages']>()
  for (const r of rows) {
    const list = byChannel.get(r.channelId) ?? []
    list.push({ senderName: selfIds.has(r.userId) ? 'אלפיר' : r.userName, text: r.text, ts: r.ts })
    byChannel.set(r.channelId, list)
  }
  return channels.map((c) => {
    const messages = byChannel.get(c.channelId) ?? []
    return {
      jid: c.channelId,
      name: displayName(c),
      labelName: KIND_LABEL[c.kind] ?? KIND_LABEL.channel!,
      priority: c.priority ?? 0,
      messageCount: messages.length,
      messages,
    }
  })
}

export async function runSlackDailyDigest(
  db: Db,
  deps: { generate?: typeof generateDailyDigestModel; now?: Date; deliver?: boolean } = {},
): Promise<SlackDigestRunResult> {
  const now = deps.now ?? new Date()
  const groups = await loadSlackDigestGroups(db, now)
  if (groups.length === 0) return { ok: true, skipped: 'no-watched', text: '', actionCount: 0 }
  const busy = groups.filter((g) => g.messageCount > 0)
  const dateLabel = formatDigestDateLabel(getDefaultTimezone(), now)

  if (busy.length === 0) {
    // A quiet Slack day is normal (weekend); only speak up when the feed itself is broken.
    const sync = await getSlackSyncStatus(db)
    const broken = !!sync.lastResult?.error
    if (!broken) return { ok: true, skipped: 'quiet', text: '', actionCount: 0 }
    const text = `${SLACK_DIGEST_TITLE} — ${dateLabel}\n\n⚠️ לא נקלטו היום הודעות מסלאק, והסנכרון האחרון נכשל (${sync.lastResult!.error}). זה לא אומר שלא קרה כלום — כדאי לבדוק בהגדרות ▸ סלאק.`
    return deliver(db, text, `# ${text}`, `⚠️ ${SLACK_DIGEST_DISPLAY_NAME} — אין הודעות נכנסות`, 0, deps.deliver !== false)
  }

  let model: DailyDigestModel | null = null
  try {
    model = await (deps.generate ?? generateDailyDigestModel)(
      busy.map((g) => ({ name: g.name, label: g.labelName ?? KIND_LABEL.channel!, priority: g.priority, messages: g.messages })),
      SLACK_DAILY_DIGEST_PROMPT,
      // The prompt owns the layout (sections + bullets); a JSON contract flattened it into one paragraph.
      { contract: 'freeform' },
    )
  } catch (err) {
    return { ok: false, text: '', actionCount: 0, error: err instanceof Error ? err.message : 'Slack digest failed' }
  }
  const arranged = arrangeDailyDigest({ dateLabel, groups, model })
  const plain = renderDailyDigestPlain(arranged, SLACK_DIGEST_TITLE)
  const markdown = renderDailyDigestMarkdown(arranged, SLACK_DIGEST_TITLE)
  const actionCount = arranged.passthrough ? countTodoBullets(arranged.narrative) : arranged.actions.length
  return deliver(db, plain, markdown, SLACK_DIGEST_TITLE, actionCount, deps.deliver !== false)
}

/** Bullets under the `לטפל` heading of a passthrough digest. */
export function countTodoBullets(narrative: string): number {
  let inTodo = false
  let n = 0
  for (const raw of narrative.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (/^(?:#{1,6}\s+|\*)[^•\-]*$/.test(line) && !/^[-•*+]\s/.test(line)) {
      inTodo = line.includes('לטפל')
      continue
    }
    if (inTodo && /^[•\-*+]\s+/.test(line)) n++
  }
  return n
}

async function deliver(
  db: Db,
  plain: string,
  markdown: string,
  title: string,
  actionCount: number,
  send: boolean,
): Promise<SlackDigestRunResult> {
  const base = { text: plain, actionCount, title, pushBody: digestPushBody(plain) }
  if (!send) return { ok: true, ...base }
  try {
    await db.insert(chatMessages).values({
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      role: 'assistant',
      content: plain,
      source: 'slack',
      createdAt: new Date().toISOString(),
    })
  } catch (err) {
    console.warn('[slack-daily-digest] chat save failed:', err)
  }
  let notificationId: string | undefined
  try {
    notificationId = await createNotification({ title, body: markdown, url: '/notifications', type: 'cron' })
  } catch (err) {
    console.warn('[slack-daily-digest] notification save failed:', err)
  }
  const channels = await resolveNotificationChannels(SLACK_DAILY_DIGEST_TYPE)
  let error: string | undefined
  if (channels.whatsapp && isBridgeConfigured()) {
    const sent = await sendBridgeText(plain)
    if (!sent.ok) error = sent.error || 'הסיכום נוצר אבל לא נשלח לוואטסאפ'
  }
  if (channels.push && notificationId) {
    try {
      await sendMobilePush(title, digestPushBody(plain), '/notifications', { notificationId })
    } catch (err) {
      console.warn('[slack-daily-digest] mobile push failed:', err)
    }
  }
  return { ok: !error, ...base, notificationId, error }
}
