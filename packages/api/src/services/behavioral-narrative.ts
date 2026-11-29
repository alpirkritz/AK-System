/**
 * Weekly relationship narrative (docs/specs/harness-behavioral-insights.md): up to three short
 * Hebrew paragraphs, one per person, built only from tag counts and verified quotes.
 * Guard: every quote the writer returns must be one we handed it, and be verbatim in its text.
 * One unverified quote drops that person's whole narrative. Cost: at most NARRATIVE_MAX_PER_WEEK calls.
 */
import { eq, inArray } from 'drizzle-orm'
import { GoogleGenerativeAI } from '@google/generative-ai'
import { harnessInsights, type getDb } from '@ak-system/database'
import { PERSON_TAG_LABELS, SELF_TAG_LABELS, type PersonTag, type SelfTag } from '@ak-system/types'
import { MIN_PATTERN_SOURCES, loadAnalysisFacts } from './behavioral-detectors'
import { blockedBehavioralPersonIds } from './behavioral-push'
import { normalizeForQuote } from './behavioral-tags'
import { nodeId } from './harness-context'
import type { HarnessInsightDraft } from './harness-reasoner'
import { people } from '@ak-system/database'

type Db = ReturnType<typeof getDb>

export const NARRATIVE_MAX_PER_WEEK = 3
export const NARRATIVE_KIND = 'relationship_coaching'

export interface NarrativeInput {
  personId: string
  name: string
  conversations: number
  selfTags: { label: string; count: number }[]
  personTags: { label: string; count: number }[]
  /** Verbatim lines, already verified against transcripts. The writer may quote only these. */
  quotes: string[]
}

export interface NarrativeOutput {
  text: string
  quotes: string[]
}

/** Injectable so tests never call Gemini. Returns null to skip. */
export type NarrativeWriter = (input: NarrativeInput) => Promise<NarrativeOutput | null>

function isoWeek(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const day = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/** True only if every returned quote was supplied and appears verbatim in the narrative text. */
export function narrativeQuotesValid(out: NarrativeOutput, allowed: string[]): boolean {
  const allow = allowed.map(normalizeForQuote)
  const text = normalizeForQuote(out.text)
  return out.quotes.every((q) => {
    const n = normalizeForQuote(q)
    return n.length >= 8 && allow.includes(n) && text.includes(n)
  })
}

function top<T extends string>(items: T[], labels: Record<T, string>) {
  const counts = new Map<T, number>()
  for (const t of items) counts.set(t, (counts.get(t) ?? 0) + 1)
  return [...counts.entries()].map(([t, count]) => ({ label: labels[t], count })).sort((a, b) => b.count - a.count).slice(0, 3)
}

export async function buildNarrativeInputs(db: Db, now: Date): Promise<NarrativeInput[]> {
  const facts = await loadAnalysisFacts(db, now)
  const byPerson = new Map<string, typeof facts>()
  for (const f of facts) for (const pid of f.personIds) byPerson.set(pid, [...(byPerson.get(pid) ?? []), f])
  const candidates = [...byPerson.entries()].filter(([, l]) => l.length >= MIN_PATTERN_SOURCES)
  if (candidates.length === 0) return []

  const ids = candidates.map(([id]) => id)
  const blocked = await blockedBehavioralPersonIds(db, ids)
  const rows = await db.select({ id: people.id, name: people.name, status: people.status }).from(people).where(inArray(people.id, ids))
  const name = new Map(rows.filter((r) => r.status === 'confirmed').map((r) => [r.id, r.name]))

  const inputs: NarrativeInput[] = []
  for (const [personId, list] of candidates) {
    if (blocked.has(personId) || !name.has(personId)) continue
    const quotes = [
      ...new Set(
        list.flatMap((f) => f.personTags.filter((t) => t.verified && t.quote && (!t.personId || t.personId === personId)).map((t) => t.quote as string)),
      ),
    ].slice(0, 4)
    inputs.push({
      personId,
      name: name.get(personId)!,
      conversations: list.length,
      selfTags: top(list.flatMap((f) => f.improveTags) as SelfTag[], SELF_TAG_LABELS),
      personTags: top(list.flatMap((f) => f.personTags.map((t) => t.tag)) as PersonTag[], PERSON_TAG_LABELS),
      quotes,
    })
  }
  // Most signal first: tags seen, then conversations.
  const signal = (i: NarrativeInput) => i.selfTags.reduce((s, t) => s + t.count, 0) + i.personTags.reduce((s, t) => s + t.count, 0)
  return inputs.sort((a, b) => signal(b) - signal(a) || b.conversations - a.conversations)
}

/** Drafts for this week. Skips anyone who already has this week's narrative (no repeat Gemini spend). */
export async function weeklyNarrativeDrafts(
  db: Db,
  now = new Date(),
  writer: NarrativeWriter = geminiNarrativeWriter,
): Promise<HarnessInsightDraft[]> {
  const week = isoWeek(now)
  const inputs = (await buildNarrativeInputs(db, now)).slice(0, NARRATIVE_MAX_PER_WEEK)
  if (inputs.length === 0) return []
  const existing = new Set(
    (await db.select({ k: harnessInsights.dedupeKey }).from(harnessInsights).where(inArray(harnessInsights.dedupeKey, inputs.map((i) => `${NARRATIVE_KIND}:${i.personId}:${week}`)))).map((r) => r.k),
  )
  const drafts: HarnessInsightDraft[] = []
  for (const input of inputs) {
    const dedupeKey = `${NARRATIVE_KIND}:${input.personId}:${week}`
    if (existing.has(dedupeKey)) continue
    let out: NarrativeOutput | null = null
    try {
      out = await writer(input)
    } catch {
      continue
    }
    if (!out || !out.text.trim() || !narrativeQuotesValid(out, input.quotes)) continue
    drafts.push({
      kind: NARRATIVE_KIND,
      title: `${input.name} — סיכום שבועי`,
      body: out.text.trim(),
      severity: 'info',
      score: 0.4,
      personId: input.personId,
      sources: [{ nodeId: nodeId('person', input.personId), kind: 'person', label: input.name }],
      dedupeKey,
      ttlDays: 7,
    })
  }
  return drafts
}

/** Open narrative keys must survive the retire-on-miss pass until they expire. */
export async function openNarrativeKeys(db: Db): Promise<string[]> {
  const rows = await db
    .select({ k: harnessInsights.dedupeKey })
    .from(harnessInsights)
    .where(eq(harnessInsights.kind, NARRATIVE_KIND))
  return rows.map((r) => r.k)
}

export const geminiNarrativeWriter: NarrativeWriter = async (input) => {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) return null
  const model = new GoogleGenerativeAI(apiKey).getGenerativeModel({
    model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    generationConfig: { responseMimeType: 'application/json' },
  })
  const prompt = `כתוב פסקה קצרה (2-3 משפטים, עברית) למנהל על מערכת היחסים שלו עם ${input.name} בחודש האחרון.
נתונים בלבד, בלי אבחנות ובלי ניחושים:
${JSON.stringify({ conversations: input.conversations, whatIDo: input.selfTags, whatTheyRaised: input.personTags }, null, 2)}
ציטוטים מותרים (מילה במילה, ורק אלה): ${JSON.stringify(input.quotes)}
כל ציטוט שתשתמש בו חייב להופיע בטקסט בדיוק כפי שנמסר וגם ברשימת quotes. אפשר בלי ציטוטים.
סיים בהצעה אחת לפעולה בשיחה הבאה.
החזר JSON: {"text":"...","quotes":["..."]}`
  const raw = (await model.generateContent(prompt)).response.text()
  const parsed = JSON.parse(raw) as Partial<NarrativeOutput>
  if (typeof parsed.text !== 'string') return null
  return { text: parsed.text, quotes: Array.isArray(parsed.quotes) ? parsed.quotes.filter((q): q is string => typeof q === 'string') : [] }
}
