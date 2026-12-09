/**
 * Suggests which project a Slack channel belongs to, from names alone.
 * Pure: it never reads or writes the database. Suggestions are only shown to the user,
 * nothing is assigned without a confirmation. docs/specs/slack-channel-project-link.md
 */

export interface MatchableProject {
  id: string
  name: string
}

export interface ChannelProjectSuggestion {
  projectId: string
  projectName: string
  score: number
}

/** Below this a name overlap is treated as coincidence. */
export const SUGGESTION_THRESHOLD = 0.6

const NOISE_TOKENS = new Set(['team', 'project', 'proj', 'chat', 'general', 'channel', 'the', 'צוות', 'פרויקט', 'ערוץ'])

/** Lowercase letters and digits only (Hebrew letters count), so "algo-4" and "Algo 4" compare equal. */
export function compactName(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0 && !NOISE_TOKENS.has(t))
}

/** 0..1. Exact match 1, a whole project name inside the channel name (or reverse) 0.85, else token overlap. */
export function nameMatchScore(channelName: string, projectName: string): number {
  const a = compactName(channelName)
  const b = compactName(projectName)
  if (!a || !b) return 0
  if (a === b) return 1

  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  const hasDigit = /\d/.test(short)
  if (long.includes(short) && (short.length >= 4 || hasDigit) && short.length >= 3) return 0.85

  const ta = tokens(channelName)
  const tb = tokens(projectName)
  if (ta.length === 0 || tb.length === 0) return 0
  const setB = new Set(tb)
  const shared = ta.filter((t) => setB.has(t)).length
  if (shared === 0) return 0
  return shared / new Set([...ta, ...tb]).size
}

/** The best project for a channel above the threshold, skipping dismissed ones. Ties resolve to no suggestion. */
export function matchChannelToProject(
  channelName: string,
  projects: MatchableProject[],
  dismissedProjectIds: string[] = [],
): ChannelProjectSuggestion | null {
  const dismissed = new Set(dismissedProjectIds)
  const scored = projects
    .filter((p) => !dismissed.has(p.id))
    .map((p) => ({ projectId: p.id, projectName: p.name, score: nameMatchScore(channelName, p.name) }))
    .filter((s) => s.score >= SUGGESTION_THRESHOLD)
    .sort((x, y) => y.score - x.score)
  if (scored.length === 0) return null
  if (scored.length > 1 && scored[0].score - scored[1].score < 0.05) return null
  return scored[0]
}
