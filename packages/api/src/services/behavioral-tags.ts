/**
 * Behavioral tags attached to a meeting analysis (docs/specs/harness-behavioral-insights.md).
 * Pure helpers: the Gemini call lives in meeting-analysis.ts, persistence in the routers.
 * A quote counts as verified only when it really occurs in the transcript.
 */
import {
  BEHAVIORAL_MIN_TRANSCRIPT_CHARS,
  BEHAVIORAL_TAGS_VERSION,
  PERSON_TAGS,
  SELF_TAGS,
  isPersonTag,
  isSelfTag,
  type SelfTag,
  type StoredPersonTag,
} from '@ak-system/types'

export interface RawPersonTag {
  personId?: string | null
  tag?: string
  quote?: string | null
}

export interface RawBehavioralTags {
  improveTags?: unknown
  personTags?: unknown
}

export interface NormalizedBehavioralTags {
  improveTags: SelfTag[]
  personTags: StoredPersonTag[]
}

/** Whitespace, geresh and quote-mark insensitive form used only for quote matching. */
export function normalizeForQuote(text: string): string {
  return text
    .replace(/[֑-ׇ]/g, '')
    .replace(/[׳'’`´"”“]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function verifyQuote(quote: string | null | undefined, transcript: string): boolean {
  if (!quote) return false
  const q = normalizeForQuote(quote)
  if (q.length < 8) return false
  return normalizeForQuote(transcript).includes(q)
}

/** Drops unknown keys, dedupes, and decides `verified` per quote. Candidate ids bound `personId`. */
export function normalizeBehavioralTags(
  raw: RawBehavioralTags,
  transcript: string,
  candidateIds: string[] = [],
): NormalizedBehavioralTags {
  const improve = Array.isArray(raw.improveTags) ? raw.improveTags : []
  const improveTags = [...new Set(improve.filter(isSelfTag))]

  const personTags: StoredPersonTag[] = []
  const seen = new Set<string>()
  if (Array.isArray(raw.personTags)) {
    for (const entry of raw.personTags as RawPersonTag[]) {
      if (!entry || !isPersonTag(entry.tag)) continue
      const personId = entry.personId && candidateIds.includes(entry.personId) ? entry.personId : null
      const quote = typeof entry.quote === 'string' && entry.quote.trim() ? entry.quote.trim() : null
      const key = `${personId ?? ''}:${entry.tag}`
      if (seen.has(key)) continue
      seen.add(key)
      personTags.push({ personId, tag: entry.tag, quote, verified: verifyQuote(quote, transcript) })
    }
  }
  return { improveTags, personTags }
}

export function isTaggable(transcript: string | null | undefined): boolean {
  return !!transcript && transcript.trim().length >= BEHAVIORAL_MIN_TRANSCRIPT_CHARS
}

/** Gemini response-schema fragment added to the analysis schema. */
export function behavioralTagsSchema(candidateIds: string[]) {
  const personId = candidateIds.length
    ? { type: 'string' as const, format: 'enum' as const, enum: candidateIds, nullable: true }
    : { type: 'string' as const, nullable: true }
  return {
    improveTags: {
      type: 'array' as const,
      description: 'Behaviors the owner showed that are worth correcting, from the fixed list only',
      items: { type: 'string' as const, format: 'enum' as const, enum: [...SELF_TAGS] },
    },
    personTags: {
      type: 'array' as const,
      description: 'Needs or states the other person expressed, with a verbatim quote',
      items: {
        type: 'object' as const,
        properties: {
          personId,
          tag: { type: 'string' as const, format: 'enum' as const, enum: [...PERSON_TAGS] },
          quote: { type: 'string' as const, description: 'Verbatim excerpt (8+ chars) copied from the transcript' },
        },
        required: ['tag', 'quote'],
      },
    },
  }
}

/** Prompt block appended to the analysis prompt. Observational, never diagnostic. */
export const BEHAVIORAL_TAGS_PROMPT = `

8. BEHAVIORAL TAGS (strict, evidence-only):
   - improveTags: pick ONLY from [${SELF_TAGS.join(', ')}] and ONLY when the transcript clearly shows the owner (Alpir) doing it. Empty array when unsure.
   - personTags: pick ONLY from [${PERSON_TAGS.join(', ')}] when the OTHER person explicitly expresses it. Each needs a verbatim "quote" copied exactly from the transcript (no paraphrase, no translation). Fill personId from PEOPLE IN THIS CONVERSATION when known.
   - Describe observable behavior only. Never diagnose or label a person psychologically.`

/** Columns written next to an analysis. Empty when nothing was tagged, so untagged rows stay at version 0. */
export function behavioralColumns(behavioral: NormalizedBehavioralTags | undefined, workspaceIds: string[]) {
  if (!behavioral) return {}
  return {
    improveTags: JSON.stringify(behavioral.improveTags),
    personTags: JSON.stringify(behavioral.personTags),
    tagsVersion: BEHAVIORAL_TAGS_VERSION,
    workspaceIds: JSON.stringify(workspaceIds),
    tagsAt: new Date().toISOString(),
  }
}

type DbForColumns = Parameters<typeof import('./person-affiliation').resolveMeetingWorkspaces>[0]

/** Resolve the meeting's worlds and return the columns to spread into `.set({ ... })`. */
export async function analysisBehavioralColumns(
  db: DbForColumns,
  meetingId: string,
  behavioral: NormalizedBehavioralTags | undefined,
) {
  if (!behavioral) return {}
  const { resolveMeetingWorkspaces } = await import('./person-affiliation')
  return behavioralColumns(behavioral, await resolveMeetingWorkspaces(db, meetingId).catch(() => []))
}
