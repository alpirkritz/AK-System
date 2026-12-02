/**
 * Pure helpers for the relationships / commitments / waiting / memory screens.
 * No React Native or network imports, so Vitest can load it directly.
 * Labels mirror `@ak-system/types` (relationship.ts) and the web components; duplicated so
 * Metro never has to resolve a workspace package (same precedent as lib/theme.ts).
 */

export type BoardTrend = 'warming' | 'cooling' | 'stable' | null
export type AttentionStatus = 'needs_1on1' | 'steady' | 'good'

export interface AttentionLike {
  status: AttentionStatus | null
  suppressed: 'scheduled' | 'acknowledged' | null
}

export type PersonSection = 'needs' | 'handled' | 'good' | 'steady' | 'thin'

/** Same split as the web board (apps/web/src/app/relationships/page.tsx). */
export function personSection(card: { attention?: AttentionLike | null }): PersonSection {
  const a = card.attention
  if (!a || a.status == null) return 'thin'
  if (a.status === 'needs_1on1') return a.suppressed ? 'handled' : 'needs'
  return a.status === 'good' ? 'good' : 'steady'
}

export const PERSON_SECTIONS: { title: string; key: PersonSection; collapsed?: boolean }[] = [
  { title: 'צריך 1:1', key: 'needs' },
  { title: 'בטיפול', key: 'handled' },
  { title: 'במצב טוב', key: 'good', collapsed: true },
  { title: 'יציבים', key: 'steady', collapsed: true },
  { title: 'עוד אין מספיק קשר כדי לשפוט', key: 'thin', collapsed: true },
]

export const CIRCLE_SECTIONS: { title: string; trend: BoardTrend }[] = [
  { title: 'חוגים מתקררים', trend: 'cooling' },
  { title: 'חוגים מתחממים', trend: 'warming' },
  { title: 'חוגים יציבים', trend: 'stable' },
  { title: 'חוגים בלי מגמה עדיין', trend: null },
]

export const ATTENTION_STATUS_LABELS: Record<string, string> = {
  needs_1on1: 'צריך 1:1',
  steady: 'יציב',
  good: 'במצב טוב',
}

export const ATTENTION_REASON_LABELS: Record<string, string> = {
  tone_drop: 'הטון ירד',
  low_1on1: '1:1 חלש',
  quiet: 'אין שיחה אישית',
}

export const CONTACT_CHANNEL_LABELS: Record<string, string> = {
  meeting: 'פגישה',
  whatsapp: 'וואטסאפ',
  whatsapp_group: 'קבוצת וואטסאפ',
  recording: 'הקלטה',
  email: 'מייל',
  slack: 'Slack',
  teams: 'Teams',
  manual: 'ידני',
}

/** Google Calendar "new event" with the person invited, for the "קבע 1:1" button. */
export function oneOnOneInviteUrl(name: string, email: string | null | undefined): string {
  let url = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(`1:1 ${name}`)}`
  if (email) url += `&add=${encodeURIComponent(email)}`
  return url
}

export function trendLabel(
  card: { trend: BoardTrend; count?: number | null; minForTrend?: number | null },
  subject: 'person' | 'circle',
): string {
  if (card.trend === 'cooling') return 'מתקרר'
  if (card.trend === 'warming') return 'מתחמם'
  if (card.trend === 'stable') return 'יציב'
  return `${card.count ?? 0}/${card.minForTrend ?? 0} ${subject === 'circle' ? 'מפגשים' : 'שיחות'}`
}

export function fmtScore(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

/** "2026-03-07" → "7.3". */
export function dayLabel(date: string): string {
  const [, m, d] = date.slice(0, 10).split('-')
  return m && d ? `${Number(d)}.${Number(m)}` : date
}

// ── Commitments ───────────────────────────────────────────────────────────────

const COMMITMENT_SOURCE_LABELS: Record<string, string> = {
  meeting_analysis: 'Notion',
  whatsapp_dm: 'WhatsApp',
  whatsapp_group: 'WhatsApp',
  email: 'Email',
  voice: 'הקלטה',
  slack_channel: 'Slack',
}

export function commitmentSourceLabel(source: string): string {
  return COMMITMENT_SOURCE_LABELS[source] ?? source
}

const SOURCE_LINK_LABELS: Record<string, string> = {
  meeting_analysis: 'לסיכום הפגישה',
  email: 'פתח ב-Gmail',
  voice: 'להקלטה',
}

export function sourceLinkLabel(source: string): string {
  return SOURCE_LINK_LABELS[source] ?? 'למקור'
}

export type SourceLink = { kind: 'route'; href: string } | { kind: 'url'; url: string }

/**
 * The server's `sourceUrl` is a web path (`/meetings/<id>`) or an absolute URL (Gmail, Slack,
 * Teams). The app's meeting route is singular, so a web path is mapped to `/meeting/<id>`.
 */
export function resolveSourceLink(sourceUrl: string | null | undefined): SourceLink | null {
  if (!sourceUrl) return null
  if (/^https?:\/\//.test(sourceUrl)) return { kind: 'url', url: sourceUrl }
  const meeting = /^\/meetings\/([^/?#]+)/.exec(sourceUrl)
  if (meeting) return { kind: 'route', href: `/meeting/${meeting[1]}` }
  return null
}

/** A raw WhatsApp JID is not a name worth showing. */
export function senderLabel(name: string | null | undefined): string | null {
  if (!name || /@(lid|s\.whatsapp\.net|g\.us)$/.test(name)) return null
  return name
}

export function phoneFromJid(jid: string | null | undefined): string | null {
  if (!jid) return null
  const match = /^(\d+)(?::\d+)?@s\.whatsapp\.net$/.exec(jid)
  if (!match) return null
  const digits = match[1]!
  if (digits.startsWith('972') && digits.length > 3) return `0${digits.slice(3)}`
  return digits
}

/** Only WhatsApp commitments have a stored message window (see `commitments.sourceContext`). */
export function hasStoredContext(source: string): boolean {
  return source === 'whatsapp_dm' || source === 'whatsapp_group'
}

export function clockLabel(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
}

export function toIsoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

export function parseIsoDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) ? null : date
}

// ── Memory ────────────────────────────────────────────────────────────────────

export const MEMORY_KIND_LABEL: Record<string, string> = {
  memory: 'זיכרון',
  knowledge: 'ידע',
  instruction: 'הוראה',
}

export const MEMORY_SOURCE_LABEL: Record<string, string> = {
  manual: 'ידני',
  auto: 'אוטומטי',
  chat: 'משיחה',
}

const LINK_PREFIX: Record<string, string> = {
  person: '👤',
  project: '📁',
  workspace: '🌐',
  topic: '#',
  agent: '🤖',
}

export function memoryLinkText(link: { kind: string; label?: string | null; entityId: string }): string {
  const prefix = LINK_PREFIX[link.kind] ?? ''
  const label = link.label || link.entityId
  return prefix === '#' ? `#${label}` : `${prefix} ${label}`.trim()
}

/** "פגישה עם דן · 07/03, ..." from the distiller's JSON evidence; null when unreadable. */
export function evidenceLabel(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const items = JSON.parse(raw) as Array<{ label?: unknown; sourceDate?: unknown }>
    if (!Array.isArray(items)) return null
    const parts = items
      .filter((e) => e && typeof e.label === 'string')
      .map((e) => {
        const date = typeof e.sourceDate === 'string' ? e.sourceDate.split('-').reverse().slice(0, 2).join('/') : ''
        return date ? `${e.label as string} · ${date}` : (e.label as string)
      })
    return parts.join(', ') || null
  } catch {
    return null
  }
}

/** Arguments for `memory.memories.list`; undefined means "everything active". */
export function memoryListFilter(
  kind: 'all' | 'memory' | 'knowledge' | 'instruction',
  scope: 'all' | 'global' | 'scoped',
): { kind?: 'memory' | 'knowledge' | 'instruction'; scope?: 'global' | 'scoped' } | undefined {
  const f: { kind?: 'memory' | 'knowledge' | 'instruction'; scope?: 'global' | 'scoped' } = {}
  if (kind !== 'all') f.kind = kind
  if (scope !== 'all') f.scope = scope
  return f.kind || f.scope ? f : undefined
}

/** `feed.createSource` only takes http(s) URLs; check before the round trip. */
export function isHttpUrl(value: string): boolean {
  return /^https?:\/\/[^\s/]+\.[^\s]+$/i.test(value.trim()) || /^https?:\/\/localhost(:\d+)?(\/\S*)?$/i.test(value.trim())
}
