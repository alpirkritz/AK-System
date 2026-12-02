/**
 * Pure helpers for rendering a recording's transcript and its speaker prompt.
 * Mirrors apps/web/src/app/voice/lib/transcript.ts (docs/specs/meeting-full-transcript-view.md).
 */

export interface TranscriptSegmentLike {
  speakerKey: string
  speakerName: string | null
  startMs: number
  text: string
}

export interface TranscriptTurn {
  speaker: string
  startMs: number
  text: string
}

/** Start of the placeholder the server writes where a chunk failed to transcribe (services/voice.ts). */
export const TRANSCRIPT_GAP_MARKER = '[לא ניתן היה לתמלל את הקטע'

export function hasTranscriptGaps(text: string | null | undefined): boolean {
  return typeof text === 'string' && text.includes(TRANSCRIPT_GAP_MARKER)
}

/** `mm:ss`, or `h:mm:ss` from one hour on. */
export function formatTimestamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

/** Consecutive segments of the same speaker read as one paragraph. */
export function groupTranscript(segments: TranscriptSegmentLike[]): TranscriptTurn[] {
  const turns: (TranscriptTurn & { key: string })[] = []
  for (const seg of segments) {
    const last = turns[turns.length - 1]
    if (last && last.key === seg.speakerKey) {
      last.text += `\n${seg.text}`
    } else {
      turns.push({ key: seg.speakerKey, speaker: seg.speakerName ?? seg.speakerKey, startMs: seg.startMs, text: seg.text })
    }
  }
  return turns.map(({ speaker, startMs, text }) => ({ speaker, startMs, text }))
}

/** `דובר: טקסט` per turn, or the stored text as a fallback. */
export function transcriptToPlainText(segments: TranscriptSegmentLike[], fallback: string | null): string {
  const turns = groupTranscript(segments)
  if (turns.length === 0) return (fallback ?? '').trim()
  return turns.map((t) => `${t.speaker}: ${t.text.replace(/\n/g, ' ')}`).join('\n')
}

export type SpeakerLike = { speakerLabel: string; state: string; personId: string | null }

/** Speakers the user is still asked about: unknown ones, and automatic matches open to correction. */
export function promptSpeakers<T extends SpeakerLike>(speakers: readonly T[]): T[] {
  return speakers.filter((s) => s.state === 'unknown' || s.state === 'auto')
}

/**
 * The `voice.identifySpeakers` answers for the current local choices: a picked person, or
 * `null` for "לא מזהה". Speakers with neither are left out (the server needs at least one).
 */
export function speakerAnswers(
  speakers: readonly SpeakerLike[],
  picks: Readonly<Record<string, string | undefined>>,
  skips: ReadonlySet<string>,
): { speakerLabel: string; personId: string | null }[] {
  const answers: { speakerLabel: string; personId: string | null }[] = []
  for (const speaker of promptSpeakers(speakers)) {
    const personId = picks[speaker.speakerLabel]
    if (personId) answers.push({ speakerLabel: speaker.speakerLabel, personId })
    else if (skips.has(speaker.speakerLabel)) answers.push({ speakerLabel: speaker.speakerLabel, personId: null })
  }
  return answers
}

/** People tagged on the recording that no speaker has yet — the likeliest answers, offered first. */
export function orderSpeakerCandidates<P extends { id: string }>(
  directory: readonly P[],
  recordingPeople: readonly P[],
  speakers: readonly SpeakerLike[],
): { suggested: P[]; rest: P[] } {
  const assigned = new Set(speakers.map((s) => s.personId).filter(Boolean))
  const suggested = recordingPeople.filter((p) => !assigned.has(p.id))
  const suggestedIds = new Set(suggested.map((p) => p.id))
  return { suggested, rest: directory.filter((p) => !suggestedIds.has(p.id)) }
}
