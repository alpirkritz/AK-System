/**
 * Tags analyses that were stored before tagging existed (docs/specs/harness-behavioral-insights.md).
 * Budget guards: only the last BEHAVIORAL_WINDOW_DAYS, at most BEHAVIORAL_DAILY_TAG_CAP tagging calls
 * per local day, only completed analyses with a long enough transcript, resumable and idempotent.
 */
import { and, asc, eq, gte, lt, sql } from 'drizzle-orm'
import { GoogleGenerativeAI } from '@google/generative-ai'
import { meetingAnalyses, meetingPeople, people, slackDigestTags, type getDb } from '@ak-system/database'
import {
  BEHAVIORAL_DAILY_TAG_CAP,
  BEHAVIORAL_MIN_TRANSCRIPT_CHARS,
  BEHAVIORAL_TAGS_VERSION,
  BEHAVIORAL_WINDOW_DAYS,
} from '@ak-system/types'
import {
  BEHAVIORAL_TAGS_PROMPT,
  behavioralColumns,
  behavioralTagsSchema,
  normalizeBehavioralTags,
  type NormalizedBehavioralTags,
  type RawBehavioralTags,
} from './behavioral-tags'
import { resolveMeetingWorkspaces } from './person-affiliation'

type Db = ReturnType<typeof getDb>

export interface TagInput {
  transcript: string
  meetingTitle: string
  candidates: { id: string; name: string }[]
}

/** Returns raw tags; injectable so tests never call Gemini. */
export type Tagger = (input: TagInput) => Promise<RawBehavioralTags>

function startOfLocalDay(now: Date): string {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.toISOString()
}

export async function taggedToday(db: Db, now = new Date()): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(meetingAnalyses)
    .where(gte(meetingAnalyses.tagsAt, startOfLocalDay(now)))
  const [digests] = await db
    .select({ n: sql<number>`count(*)` })
    .from(slackDigestTags)
    .where(gte(slackDigestTags.tagsAt, startOfLocalDay(now)))
  return Number(row?.n ?? 0) + Number(digests?.n ?? 0)
}

export async function pendingAnalysisCount(db: Db, now = new Date()): Promise<number> {
  const since = new Date(now.getTime() - BEHAVIORAL_WINDOW_DAYS * 86400000).toISOString()
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(meetingAnalyses)
    .where(and(
      eq(meetingAnalyses.status, 'completed'),
      lt(meetingAnalyses.tagsVersion, BEHAVIORAL_TAGS_VERSION),
      gte(meetingAnalyses.createdAt, since),
      sql`length(coalesce(${meetingAnalyses.transcriptText}, '')) >= ${BEHAVIORAL_MIN_TRANSCRIPT_CHARS}`,
    ))
  return Number(row?.n ?? 0)
}

export async function backfillAnalysisTags(
  db: Db,
  opts: { limit?: number; now?: Date; tagger?: Tagger } = {},
): Promise<{ tagged: number; remaining: number; capLeft: number }> {
  const now = opts.now ?? new Date()
  const tagger = opts.tagger ?? geminiTagger
  const used = await taggedToday(db, now)
  const capLeft = Math.max(0, BEHAVIORAL_DAILY_TAG_CAP - used)
  const take = Math.min(opts.limit ?? 50, capLeft)
  const since = new Date(now.getTime() - BEHAVIORAL_WINDOW_DAYS * 86400000).toISOString()

  let tagged = 0
  if (take > 0) {
    const rows = await db
      .select({ id: meetingAnalyses.id, meetingId: meetingAnalyses.meetingId, transcript: meetingAnalyses.transcriptText })
      .from(meetingAnalyses)
      .where(and(
        eq(meetingAnalyses.status, 'completed'),
        lt(meetingAnalyses.tagsVersion, BEHAVIORAL_TAGS_VERSION),
        gte(meetingAnalyses.createdAt, since),
        sql`length(coalesce(${meetingAnalyses.transcriptText}, '')) >= ${BEHAVIORAL_MIN_TRANSCRIPT_CHARS}`,
      ))
      .orderBy(asc(meetingAnalyses.createdAt))
      .limit(take)

    for (const r of rows) {
      const attendees = await db
        .select({ id: people.id, name: people.name })
        .from(meetingPeople)
        .innerJoin(people, eq(people.id, meetingPeople.personId))
        .where(eq(meetingPeople.meetingId, r.meetingId))
      let normalized: NormalizedBehavioralTags
      try {
        const raw = await tagger({ transcript: r.transcript ?? '', meetingTitle: r.meetingId, candidates: attendees })
        normalized = normalizeBehavioralTags(raw, r.transcript ?? '', attendees.map((a) => a.id))
      } catch {
        continue // leave it untagged; the next run retries, the cap counts only successes
      }
      const workspaceIds = await resolveMeetingWorkspaces(db, r.meetingId).catch(() => [])
      await db.update(meetingAnalyses).set(behavioralColumns(normalized, workspaceIds)).where(eq(meetingAnalyses.id, r.id))
      tagged++
    }
  }
  return { tagged, remaining: await pendingAnalysisCount(db, now), capLeft: Math.max(0, capLeft - tagged) }
}

/** Tag-only Gemini call over a stored transcript. Never re-runs the full analysis. */
export const geminiTagger: Tagger = async ({ transcript, candidates }) => {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) throw new Error('GEMINI_API_KEY not configured')
  const model = new GoogleGenerativeAI(apiKey).getGenerativeModel({
    model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'object',
        properties: behavioralTagsSchema(candidates.map((c) => c.id)),
        required: ['improveTags', 'personTags'],
      } as never,
    },
  })
  const people = candidates.length
    ? `\nPEOPLE IN THIS CONVERSATION:\n${candidates.map((c) => `  - id=${c.id}; name="${c.name}"`).join('\n')}\n`
    : ''
  const prompt = `You tag one conversation transcript for a manager's self-review. The owner is Alpir.${people}${BEHAVIORAL_TAGS_PROMPT}\n\n---\nTRANSCRIPT:\n${transcript}\n---\nReturn JSON with improveTags and personTags only.`
  const res = await model.generateContent(prompt)
  return JSON.parse(res.response.text()) as RawBehavioralTags
}
