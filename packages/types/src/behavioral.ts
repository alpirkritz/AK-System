/**
 * Behavioral-insight taxonomy (docs/specs/harness-behavioral-insights.md).
 * Stable English keys, Hebrew labels. Single source of truth: never hardcode these elsewhere.
 * No diagnostic or clinical labels belong here.
 */

/** What the owner did in the conversation. */
export const SELF_TAGS = [
  'small_talk_long',
  'no_closure',
  'solutions_before_questions',
  'interrupted',
  'mixed_praise_and_criticism',
  'dismissed_topic',
  'vague_expectations',
  'venting_without_decision',
] as const
export type SelfTag = (typeof SELF_TAGS)[number]

/** What the other person raised or showed. */
export const PERSON_TAGS = [
  'recognition_need',
  'overload',
  'loss_of_meaning',
  'role_ambiguity',
  'excluded_from_decisions',
] as const
export type PersonTag = (typeof PERSON_TAGS)[number]

/** Slack digests also carry this one. */
export const SLACK_ONLY_TAGS = ['unanswered'] as const

export const SELF_TAG_LABELS: Record<SelfTag, string> = {
  small_talk_long: 'שיחת חולין ארוכה על חשבון ההחלטות',
  no_closure: 'השיחה נסגרה בלי סיכום והחלטה',
  solutions_before_questions: 'פתרונות לפני שאלות',
  interrupted: 'קטיעה באמצע דבריו/ה',
  mixed_praise_and_criticism: 'ערבוב מחמאה וביקורת',
  dismissed_topic: 'נושא שהועלה נדחה הצידה',
  vague_expectations: 'ציפיות לא מוגדרות',
  venting_without_decision: 'פריקה בלי החלטה',
}

export const PERSON_TAG_LABELS: Record<PersonTag, string> = {
  recognition_need: 'צורך בהכרה וקרדיט',
  overload: 'עומס',
  loss_of_meaning: 'ירידה בתחושת משמעות',
  role_ambiguity: 'חוסר בהירות בתפקיד',
  excluded_from_decisions: 'תחושה שמחליטים בלעדיה/ו',
}

/** Rolling horizon for tagging and detectors: older conversations are never read. */
export const BEHAVIORAL_WINDOW_DAYS = 30
/** Hard cap of tagging LLM calls per day (budget guard). */
export const BEHAVIORAL_DAILY_TAG_CAP = 100
/** Analyses shorter than this are not tagged. */
export const BEHAVIORAL_MIN_TRANSCRIPT_CHARS = 1500
/** Bump when the taxonomy changes so rows can be re-tagged. */
export const BEHAVIORAL_TAGS_VERSION = 1

/** A person tag as stored on an analysis. `verified` = the quote exists in the transcript. */
export interface StoredPersonTag {
  personId: string | null
  tag: PersonTag
  quote: string | null
  verified: boolean
}

export function isSelfTag(value: unknown): value is SelfTag {
  return typeof value === 'string' && (SELF_TAGS as readonly string[]).includes(value)
}

export function isPersonTag(value: unknown): value is PersonTag {
  return typeof value === 'string' && (PERSON_TAGS as readonly string[]).includes(value)
}

/** Speaker labels that must never be treated as a person's name or alias. */
const SPEAKER_LABEL_RE = /^\s*(?:דובר|דוברת|speaker|spk|speaker_)\s*[_\-:#]?\s*\d+\s*$/i

export function isSpeakerLabel(value: string): boolean {
  return SPEAKER_LABEL_RE.test(value)
}
