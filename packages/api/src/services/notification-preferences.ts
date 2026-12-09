import { eq } from 'drizzle-orm'
import { getDb, queryRows, notificationPreferences, pushSubscriptions, fcmPushTokens } from '@ak-system/database'
import { isBridgeConfigured } from './whatsapp-bridge-client'

export type NotificationChannel = 'whatsapp' | 'push' | 'telegram'
export type NotificationCategory = 'cron' | 'agent' | 'whatsapp' | 'hugo'

export interface NotificationTypeDef {
  id: string
  category: NotificationCategory
  label: string
  description: string
  availableChannels: NotificationChannel[]
  schedulable: boolean
  defaultTime?: string
  /** Whether this event can run an ABC agent instead of the built-in template. */
  routable?: boolean
  /** Suggested agent for the UI picker (not auto-applied). */
  suggestedAgentId?: string
  /**
   * Agent that actually runs this event when the user has not routed it anywhere.
   * Unlike `suggestedAgentId` this is applied, not just displayed — for events whose
   * raw output is only useful with an agent's judgment. An explicit routing wins,
   * and the caller's template remains the fallback if the agent run fails.
   */
  defaultAgentId?: string
  /**
   * Per-channel default when no preference row exists yet (e.g. a brand-new
   * type). Missing entries default to `true` (existing behavior — every
   * available channel on until the user changes it). Used for staged
   * rollouts like tier1_qa_daily_update, which ships WhatsApp off until
   * manually enabled. See docs/specs/tier1-qa-whatsapp-agent.md.
   */
  defaultChannels?: Partial<Record<NotificationChannel, boolean>>
}

const ALL_CHANNELS: NotificationChannel[] = ['whatsapp', 'push', 'telegram']
const PUSH_ONLY: NotificationChannel[] = ['push']

function defaultChannelValue(def: NotificationTypeDef | undefined, channel: NotificationChannel): boolean {
  return def?.defaultChannels?.[channel] ?? true
}

/** Static catalog of every notification the system can emit. */
export const NOTIFICATION_TYPES: NotificationTypeDef[] = [
  {
    id: 'morning_briefing',
    category: 'cron',
    label: 'תדריך בוקר',
    description: 'סיכום היומן והמשימות של היום',
    availableChannels: ALL_CHANNELS,
    schedulable: true,
    defaultTime: '07:00',
    routable: true,
    // 03 reads the user's customized morning-brief card; 06's hardcoded
    // calendar-parity override used to silently win over the user's edits.
    suggestedAgentId: '03_morning_briefing',
  },
  {
    id: 'task_reminder',
    category: 'cron',
    label: 'תזכורת משימות',
    description: 'סיכום משימות שעבר מועדן או להיום — נשלח לכל היותר פעם ביום',
    availableChannels: ALL_CHANNELS,
    schedulable: false,
    routable: true,
  },
  {
    id: 'pre_meeting_briefing',
    category: 'cron',
    label: 'הכנה לפגישה',
    description: '15 דקות לפני כל פגישה',
    availableChannels: ALL_CHANNELS,
    schedulable: false,
    routable: true,
    suggestedAgentId: '04_meeting_prep_herald',
  },
  {
    id: 'daily_meeting_summary',
    category: 'cron',
    label: 'סיכום יומי',
    description: 'סיכום הפגישות של היום בסוף היום',
    availableChannels: ALL_CHANNELS,
    schedulable: true,
    defaultTime: '20:00',
    routable: true,
    suggestedAgentId: '03_morning_briefing',
  },
  {
    id: 'feed_digest',
    category: 'cron',
    label: 'עדכון חדשות',
    description: 'תקציר כתבות מהפידים שהוגדרו',
    availableChannels: ALL_CHANNELS,
    schedulable: false,
  },
  {
    id: 'finance_insight',
    category: 'cron',
    label: 'התראת פיננסים',
    description: 'תובנה פיננסית חריגה שנמצאה בבדיקה היומית — לכל היותר פעם ביום',
    availableChannels: ALL_CHANNELS,
    schedulable: false,
  },
  {
    id: 'harness_insight',
    category: 'cron',
    label: 'תובנות חוצות-תחומים',
    description: 'קישורים שה-Harness מצא בין פגישות, וואטסאפ, התחייבויות ופיננסים — רק תובנות דחופות נשלחות',
    availableChannels: ALL_CHANNELS,
    schedulable: false,
    routable: true,
    // A list of detector output is facts without a recommendation, so this one runs
    // through Hugo unless the user picks someone else.
    defaultAgentId: '01_Hugo_orchestrator',
  },
  {
    id: 'behavioral_insight',
    category: 'cron',
    label: 'תובנות על שיחות',
    description: 'דפוסים חוזרים בשיחות שלך (דחוף: מיד, עד אחת ביום; השאר: סיכום אחד בימי ראשון). הטקסט במסך הנעילה כללי.',
    availableChannels: ALL_CHANNELS,
    schedulable: false,
  },
  {
    id: 'agent_run',
    category: 'agent',
    label: 'סוכנים מתוזמנים',
    description: 'פלט של סוכני ABC שרצים לפי לוח זמנים — שעות נקבעות במסך הסוכנים',
    availableChannels: ALL_CHANNELS,
    schedulable: false,
  },
  {
    id: 'whatsapp_fomo',
    category: 'whatsapp',
    label: 'התראת FOMO',
    description: 'ריבוי הודעות בקבוצה בזמן קצר — נשלח ל-WhatsApp; כאן שולטים בפוש',
    availableChannels: PUSH_ONLY,
    schedulable: false,
  },
  {
    id: 'whatsapp_keyword',
    category: 'whatsapp',
    label: 'מילת מפתח',
    description: 'זיהוי מילת מפתח בקבוצה — נשלח ל-WhatsApp; כאן שולטים בפוש',
    availableChannels: PUSH_ONLY,
    schedulable: false,
  },
  {
    id: 'whatsapp_group_summary',
    category: 'whatsapp',
    label: 'סיכום קבוצה',
    description: 'סיכום מתוזמן של קבוצות — נשלח ל-WhatsApp; כאן שולטים בפוש',
    availableChannels: PUSH_ONLY,
    schedulable: false,
  },
  {
    id: 'whatsapp_bridge_health',
    category: 'whatsapp',
    label: 'הגשר לוואטסאפ לא עובד',
    description: 'התראה כשהודעות מוואטסאפ מפסיקות להגיע למערכת או שהגשר מנותק, והודעה כשהוא חוזר',
    availableChannels: ['push', 'telegram'],
    schedulable: false,
  },
  {
    id: 'whatsapp_daily_digest',
    category: 'whatsapp',
    label: 'סיכום קבוצות יומי',
    description: 'סיכום אחד של כל הקבוצות במעקב',
    availableChannels: ALL_CHANNELS,
    schedulable: true,
    defaultTime: '20:30',
  },
  {
    id: 'slack_daily_digest',
    category: 'whatsapp',
    label: 'סיכום סלאק יומי',
    description: 'סיכום אחד של היום בערוצים, בקבוצות ובהודעות הפרטיות בסלאק שבמעקב',
    availableChannels: ALL_CHANNELS,
    schedulable: true,
    defaultTime: '18:30',
  },
  {
    id: 'slack_fomo',
    category: 'whatsapp',
    label: 'FOMO בסלאק',
    description: 'ריבוי הודעות בערוץ Slack בזמן קצר — פוש בלבד',
    availableChannels: PUSH_ONLY,
    schedulable: false,
  },
  {
    id: 'tier1_qa_daily_update',
    category: 'agent',
    label: 'עדכון QA יומי — Tier 1',
    description: 'עדכון בדיקות Tier 1 היומי (Notion) לדור ואור',
    availableChannels: ALL_CHANNELS,
    schedulable: true,
    defaultTime: '07:00',
    routable: true,
    suggestedAgentId: '10_tier1_qa_reporter',
    // Draft-mode rollout (docs/specs/tier1-qa-whatsapp-agent.md): visible via
    // push/in-app only until Alpir reviews a few clean runs and flips this on
    // in Settings — never auto-enabled just because a preference row is saved.
    defaultChannels: { whatsapp: false },
  },
  // Release notes are split by environment like monitoring, so Dev can go to WhatsApp only while
  // Prod also pushes to the app (docs/specs/release-env-and-commitment-notifications.md).
  {
    id: 'notion_release_notes',
    category: 'agent',
    label: '🔴 Release notes — Prod (קבוצת טכני)',
    description: 'הודעת release notes לקבוצת "טכני" על רשומה חדשה בטבלת הדיפלוי ב-Notion (גם כשהסביבה ריקה או לא מוכרת)',
    availableChannels: ALL_CHANNELS,
    schedulable: false,
    // Draft-mode rollout: in-app/push only until WhatsApp is switched on in Settings.
    defaultChannels: { whatsapp: false },
  },
  {
    id: 'notion_release_notes_dev',
    category: 'agent',
    label: '🟢 Release notes — Dev (קבוצת טכני)',
    description: 'release notes מסביבת Dev — לקבוצת "טכני"; כברירת מחדל בלי פוש באפליקציה',
    availableChannels: ALL_CHANNELS,
    schedulable: false,
    defaultChannels: { whatsapp: true, push: false, telegram: false },
  },
  // Monitoring alerts are split by environment so each can be routed on its own in Settings
  // (docs/specs/notion-monitoring-listener.md). The listener picks the type from the record's Env.
  {
    id: 'notion_monitoring_prod',
    category: 'agent',
    label: '🔴 Monitoring Alert — Prod',
    description: 'התראת ניטור מסביבת Prod (גם כשהסביבה ריקה או לא מוכרת) — לקבוצת "monitoring"; כאן קובעים אם גם פוש באפליקציה',
    availableChannels: ALL_CHANNELS,
    schedulable: false,
    defaultChannels: { whatsapp: true, push: true, telegram: false },
  },
  {
    id: 'notion_monitoring_dev',
    category: 'agent',
    label: '🟢 Monitoring Alert — Dev',
    description: 'התראת ניטור מסביבת Dev — לקבוצת "monitoring"; כברירת מחדל בלי פוש באפליקציה',
    availableChannels: ALL_CHANNELS,
    schedulable: false,
    defaultChannels: { whatsapp: true, push: false, telegram: false },
  },
  // Proposed commitments (WhatsApp / Slack / email scans). Used to be an unconditional in-app row;
  // now "enabled" gates the in-app row and "push" the phone push. Push is off by default (noise).
  {
    id: 'commitment_proposed',
    category: 'cron',
    label: 'התחייבויות חדשות שזוהו',
    description: 'כשנמצאות התחייבויות חדשות בוואטסאפ / סלאק / אימייל. כיבוי = בלי התראה בכלל (הן עדיין מופיעות בדף ההתחייבויות); פוש = גם התראה למכשיר',
    availableChannels: ['push'],
    schedulable: false,
    defaultChannels: { push: false },
  },
  {
    id: 'gcp_cost_watch',
    category: 'cron',
    label: 'עלויות GCP — סיכום יומי',
    description: 'עלות GCP של אתמול (ברוטו ונטו), עם 🔴 כשיש חריגה — הודעה אחת ביום בבוקר',
    availableChannels: ALL_CHANNELS,
    schedulable: false,
  },
  {
    id: 'hugo_reply',
    category: 'hugo',
    label: 'תשובות הוגו',
    description: 'תשובה של הוגו ל-WhatsApp — כאן שולטים בהתראת הפוש למכשיר',
    availableChannels: PUSH_ONLY,
    schedulable: false,
  },
]

const TYPE_BY_ID = new Map(NOTIFICATION_TYPES.map((t) => [t.id, t]))

export interface ResolvedChannels {
  enabled: boolean
  whatsapp: boolean
  push: boolean
  telegram: boolean
}

export interface NotificationPrefItem extends NotificationTypeDef {
  enabled: boolean
  channels: { whatsapp: boolean; push: boolean; telegram: boolean }
  scheduleTimes: string[]
  agentId: string | null
  triggerMessage: string | null
}

export interface ChannelStatus {
  whatsapp: boolean
  telegram: boolean
  /** Web Push (PWA / Mac browser) — VAPID keys configured on server */
  push: boolean
  /** At least one Web Push subscription registered */
  webPushDevices: number
  /** At least one FCM push token registered (ARO APK) */
  fcmPushDevices: number
}

function parseTimes(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw) as unknown
    return Array.isArray(v) ? v.map(String).filter((s) => /^\d{2}:\d{2}$/.test(s)) : []
  } catch {
    return []
  }
}

async function getRow(typeId: string) {
  const rows = await queryRows<typeof notificationPreferences.$inferSelect>(
    getDb()
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.typeId, typeId))
      .limit(1),
  )
  return rows[0] ?? null
}

/**
 * Resolve which channels a notification type should be delivered to.
 * No row (or unknown type) = enabled on every channel the type supports.
 */
export async function resolveNotificationChannels(typeId: string): Promise<ResolvedChannels> {
  const def = TYPE_BY_ID.get(typeId)
  const supports = (ch: NotificationChannel) => !def || def.availableChannels.includes(ch)

  try {
    const row = await getRow(typeId)
    if (!row) {
      return {
        enabled: true,
        whatsapp: supports('whatsapp') && defaultChannelValue(def, 'whatsapp'),
        push: supports('push') && defaultChannelValue(def, 'push'),
        telegram: supports('telegram') && defaultChannelValue(def, 'telegram'),
      }
    }
    return {
      enabled: !!row.enabled,
      whatsapp: supports('whatsapp') && !!row.channelWhatsapp,
      push: supports('push') && !!row.channelPush,
      telegram: supports('telegram') && !!row.channelTelegram,
    }
  } catch (err) {
    console.warn('[notification-preferences] resolve failed, defaulting to all channels:', err)
    return {
      enabled: true,
      whatsapp: supports('whatsapp') && defaultChannelValue(def, 'whatsapp'),
      push: supports('push') && defaultChannelValue(def, 'push'),
      telegram: supports('telegram') && defaultChannelValue(def, 'telegram'),
    }
  }
}

/** Read enabled + schedule config for a schedulable type. */
export async function getSchedulablePreference(
  typeId: string,
): Promise<{ enabled: boolean; scheduleTimes: string[]; lastSentAt: string | null }> {
  const def = TYPE_BY_ID.get(typeId)
  const fallbackTimes = def?.defaultTime ? [def.defaultTime] : []
  try {
    const row = await getRow(typeId)
    if (!row) return { enabled: true, scheduleTimes: fallbackTimes, lastSentAt: null }
    const times = parseTimes(row.scheduleTimes)
    return {
      enabled: !!row.enabled,
      scheduleTimes: times.length > 0 ? times : fallbackTimes,
      lastSentAt: row.lastSentAt ?? null,
    }
  } catch (err) {
    console.warn('[notification-preferences] getSchedulable failed:', err)
    return { enabled: true, scheduleTimes: fallbackTimes, lastSentAt: null }
  }
}

/** Read agent routing for an event type. agentId null = use built-in template. */
export async function getNotificationRouting(
  typeId: string,
): Promise<{ agentId: string | null; triggerMessage: string | null }> {
  const def = TYPE_BY_ID.get(typeId)
  if (!def?.routable) return { agentId: null, triggerMessage: null }
  try {
    const row = await getRow(typeId)
    const agentId = row?.agentId?.trim() || null
    return { agentId, triggerMessage: row?.triggerMessage?.trim() || null }
  } catch (err) {
    console.warn('[notification-preferences] getRouting failed:', err)
    return { agentId: null, triggerMessage: null }
  }
}

/** Stamp last_sent_at for a schedulable type (creates the row if missing). */
export async function markNotificationSent(typeId: string): Promise<void> {
  try {
    const now = new Date().toISOString()
    const existing = await getRow(typeId)
    const db = getDb()
    if (existing) {
      await db
        .update(notificationPreferences)
        .set({ lastSentAt: now, updatedAt: now })
        .where(eq(notificationPreferences.typeId, typeId))
    } else {
      await db.insert(notificationPreferences).values({
        typeId,
        enabled: true,
        channelWhatsapp: true,
        channelPush: true,
        channelTelegram: true,
        scheduleTimes: null,
        lastSentAt: now,
        updatedAt: now,
      })
    }
  } catch (err) {
    console.warn('[notification-preferences] markSent failed:', err)
  }
}

function calendarDayInTz(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

/** Whether this type already fired today (calendar day) in the timezone. */
export function wasNotificationSentToday(
  lastSentAt: string | null | undefined,
  timezone: string,
): boolean {
  if (!lastSentAt) return false
  try {
    const sentDay = calendarDayInTz(new Date(lastSentAt), timezone)
    const today = calendarDayInTz(new Date(), timezone)
    return sentDay === today
  } catch {
    return false
  }
}

/** Whether this type already fired for the given day + HH:MM slot in the timezone. */
export function wasNotificationSentInSlot(
  lastSentAt: string | null | undefined,
  slot: string,
  timezone: string,
): boolean {
  if (!lastSentAt) return false
  try {
    const sentDate = new Date(lastSentAt)
    const sentSlot = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(sentDate)
    const sentDay = calendarDayInTz(sentDate, timezone)
    const today = calendarDayInTz(new Date(), timezone)

    return sentDay === today && sentSlot === slot
  } catch {
    return false
  }
}

/** Full catalog merged with stored preferences for the settings UI. */
export async function listNotificationPreferences(): Promise<NotificationPrefItem[]> {
  const rows = await queryRows<typeof notificationPreferences.$inferSelect>(
    getDb().select().from(notificationPreferences),
  )
  const byId = new Map(rows.map((r) => [r.typeId, r]))

  return NOTIFICATION_TYPES.map((def) => {
    const row = byId.get(def.id)
    const times = parseTimes(row?.scheduleTimes)
    return {
      ...def,
      enabled: row ? !!row.enabled : true,
      channels: {
        whatsapp:
          def.availableChannels.includes('whatsapp') &&
          (row ? !!row.channelWhatsapp : defaultChannelValue(def, 'whatsapp')),
        push:
          def.availableChannels.includes('push') &&
          (row ? !!row.channelPush : defaultChannelValue(def, 'push')),
        telegram:
          def.availableChannels.includes('telegram') &&
          (row ? !!row.channelTelegram : defaultChannelValue(def, 'telegram')),
      },
      scheduleTimes:
        times.length > 0 ? times : def.defaultTime ? [def.defaultTime] : [],
      agentId: row?.agentId?.trim() || null,
      triggerMessage: row?.triggerMessage?.trim() || null,
    }
  })
}

export interface UpsertPreferenceInput {
  typeId: string
  enabled?: boolean
  channels?: { whatsapp?: boolean; push?: boolean; telegram?: boolean }
  scheduleTimes?: string[]
  agentId?: string | null
  triggerMessage?: string | null
}

/** Create or update a single preference. Returns the merged catalog item. */
export async function upsertNotificationPreference(
  input: UpsertPreferenceInput,
): Promise<NotificationPrefItem> {
  const def = TYPE_BY_ID.get(input.typeId)
  if (!def) throw new Error(`Unknown notification type: ${input.typeId}`)
  if (input.scheduleTimes && !def.schedulable) {
    throw new Error('סוג התראה זה אינו תומך בקביעת שעה')
  }
  if (input.agentId && !def.routable) {
    throw new Error('סוג התראה זה אינו תומך בניתוב לסוכן')
  }

  const db = getDb()
  const now = new Date().toISOString()
  const prev = await getRow(input.typeId)

  const scheduleTimes =
    input.scheduleTimes !== undefined
      ? input.scheduleTimes
      : prev
        ? parseTimes(prev.scheduleTimes)
        : def.defaultTime
          ? [def.defaultTime]
          : []

  const agentId =
    input.agentId !== undefined ? (input.agentId?.trim() || null) : (prev?.agentId ?? null)
  const triggerMessage =
    input.triggerMessage !== undefined
      ? (input.triggerMessage?.trim() || null)
      : (prev?.triggerMessage ?? null)

  const row = {
    typeId: input.typeId,
    enabled: input.enabled ?? (prev ? !!prev.enabled : true),
    channelWhatsapp: input.channels?.whatsapp ?? (prev ? !!prev.channelWhatsapp : defaultChannelValue(def, 'whatsapp')),
    channelPush: input.channels?.push ?? (prev ? !!prev.channelPush : defaultChannelValue(def, 'push')),
    channelTelegram: input.channels?.telegram ?? (prev ? !!prev.channelTelegram : defaultChannelValue(def, 'telegram')),
    scheduleTimes: scheduleTimes.length > 0 ? JSON.stringify(scheduleTimes) : null,
    lastSentAt: prev?.lastSentAt ?? null,
    agentId,
    triggerMessage,
    updatedAt: now,
  }

  if (prev) {
    await db
      .update(notificationPreferences)
      .set(row)
      .where(eq(notificationPreferences.typeId, input.typeId))
  } else {
    await db.insert(notificationPreferences).values(row)
  }

  return {
    ...def,
    enabled: row.enabled,
    channels: {
      whatsapp: def.availableChannels.includes('whatsapp') && row.channelWhatsapp,
      push: def.availableChannels.includes('push') && row.channelPush,
      telegram: def.availableChannels.includes('telegram') && row.channelTelegram,
    },
    scheduleTimes,
    agentId,
    triggerMessage,
  }
}

/** Drop all stored preferences so every type reverts to its default. */
export async function resetNotificationPreferences(): Promise<number> {
  const rows = await queryRows<{ typeId: string }>(
    getDb().select({ typeId: notificationPreferences.typeId }).from(notificationPreferences),
  )
  await getDb().delete(notificationPreferences)
  return rows.length
}

/** Server-side connectivity of each delivery channel. */
export async function getChannelStatus(): Promise<ChannelStatus> {
  const db = getDb()
  const [webSubs, fcmRows] = await Promise.all([
    db.select().from(pushSubscriptions).all(),
    db.select().from(fcmPushTokens).all(),
  ])
  return {
    whatsapp: isBridgeConfigured(),
    telegram: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_ALLOWED_CHAT_ID),
    push: Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY),
    webPushDevices: webSubs.length,
    fcmPushDevices: fcmRows.length,
  }
}
