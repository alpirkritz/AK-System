/**
 * Gemini-based insight generation over persisted WhatsApp group messages.
 * Self-contained (mirrors feed-summarizer.ts) so tRPC procedures can call it
 * directly. Only runs when GEMINI_API_KEY is set.
 */
import { orgPromptBlock } from './org-chart'
import { GoogleGenerativeAI, type GenerationConfig } from '@google/generative-ai'
import { getDefaultTimezone } from '../lib/calendar-dates'
import { QUIET_DAY_BODY } from './whatsapp-summary-clusters'
import { ownerIdentityPrompt } from './self-person'

export type GroupInsightMode = 'summary' | 'topics' | 'style'

export interface InsightMessage {
  senderName: string
  text: string
  ts: number
}

export interface DigestGroupInput {
  groupJid: string
  name: string
  priority: number
  messages: InsightMessage[]
}

export interface DigestItem {
  groupJid: string
  name: string
  priority: number
  score: number
  messageCount: number
  topic: string | null
}

export interface CrossGroupDigestResult {
  text: string
  items: DigestItem[]
}

function geminiModelId(): string {
  return process.env.GEMINI_MODEL || 'gemini-2.5-flash'
}

function geminiGenerationConfig(): GenerationConfig {
  const model = geminiModelId()
  if (model.startsWith('gemini-3')) {
    const level = (process.env.GEMINI_THINKING_LEVEL || 'high').toLowerCase()
    return { thinkingConfig: { thinkingLevel: level } } as GenerationConfig
  }
  if (model.includes('2.5')) {
    const raw = process.env.GEMINI_THINKING_BUDGET?.trim()
    const budget = raw !== undefined && raw !== '' ? Number(raw) : -1
    return { thinkingConfig: { thinkingBudget: Number.isFinite(budget) ? budget : -1 } } as GenerationConfig
  }
  return {}
}

export function getModel() {
  const key = process.env.GEMINI_API_KEY
  if (!key) throw new Error('GEMINI_API_KEY is not set')
  const genAI = new GoogleGenerativeAI(key)
  return genAI.getGenerativeModel({ model: geminiModelId(), generationConfig: geminiGenerationConfig() })
}

/** Message lines for the prompt, timestamped in the system timezone (not the server's UTC). */
function formatLines(messages: InsightMessage[]): string {
  const timeZone = getDefaultTimezone()
  return messages
    .map((m) => {
      const time = new Date(m.ts).toLocaleString('he-IL', {
        timeZone,
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
      return `[${time}] ${m.senderName}: ${m.text}`
    })
    .join('\n')
}

/** Where the group lives: a WhatsApp group, or a Slack channel / group DM at work. */
export type InsightPlatform = 'whatsapp' | 'slack'

const PLACE: Record<InsightPlatform, string> = { whatsapp: 'WhatsApp group', slack: 'work Slack conversation' }

const MODE_PROMPTS: Record<GroupInsightMode, (name: string, place: string) => string[]> = {
  summary: (name, place) => [
    `A friend is briefing the user about what happened in the ${place} "${name}".`,
    'Write in natural spoken Hebrew (unless most messages are in English).',
    'Sound like a friend telling you over coffee — not a report, no bullet points, no labels.',
    'Cover naturally: what the conversation was about, what people discussed, any outcome or decision, and the overall vibe.',
    '3–6 short sentences. Do not invent facts not in the messages. Do not quote long excerpts.',
    'If nothing meaningful happened, say that plainly in a casual tone.',
  ],
  topics: (name, place) => [
    `Analyze the ${place} "${name}" and tell the user what is being discussed.`,
    'Write in Hebrew (unless most messages are in English).',
    'Structure: a short opening line, then 3–6 bullet points — each a distinct topic or open thread.',
    'For each topic note if there is a decision, an open question, or something that needs the user\'s attention.',
    'Be concrete and grounded in the messages. Do not invent facts.',
  ],
  style: (name, place) => [
    `Study the ${place} "${name}" over this period and produce insight about it, not just a summary.`,
    'Write in Hebrew (unless most messages are in English).',
    'Cover: recurring themes, the tone/vibe, who drives the conversation, and any patterns you notice over time.',
    'Then add YOUR OWN original observations and suggestions, clearly framed as your opinion (e.g. "לדעתי", "שווה לשים לב").',
    'Keep it insightful and specific. Do not invent facts about people; base patterns on the messages.',
  ],
}

/** Generate a per-group insight (summary / topics / style) in Hebrew. */
export async function generateGroupInsight(
  displayName: string,
  messages: InsightMessage[],
  mode: GroupInsightMode,
  rangeLabel?: string,
  platform: InsightPlatform = 'whatsapp',
): Promise<string> {
  if (messages.length === 0) {
    return rangeLabel
      ? `אין הודעות בקבוצה בטווח הזה (${rangeLabel}).`
      : 'אין הודעות בקבוצה בטווח הזמן שנבחר.'
  }
  const model = getModel()
  const prompt = [
    ...MODE_PROMPTS[mode](displayName, PLACE[platform]),
    ...(rangeLabel
      ? [
          `The messages below cover exactly this period: ${rangeLabel} (Israel local time, timestamps shown as DD.MM, HH:MM).`,
          'Only describe what happened in this period. Do not claim anything about times outside it.',
        ]
      : []),
    '',
    'Messages:',
    formatLines(messages),
  ].join('\n')

  const result = await model.generateContent(prompt)
  const body = result.response.text().trim()
  if (!body) throw new Error('Empty insight from Gemini')
  return body.slice(0, 60000)
}

interface DigestJson {
  narrative?: string
  items?: { group?: string; topic?: string }[]
}

/**
 * Generate a single prioritized briefing across multiple groups.
 * Groups should be pre-sorted by importance (highest first). Returns a Hebrew
 * narrative plus per-group topic lines merged back into the caller's metadata.
 */
export async function generateCrossGroupDigest(
  groups: (DigestGroupInput & { score: number })[],
  rangeLabel?: string,
): Promise<CrossGroupDigestResult> {
  const withMessages = groups.filter((g) => g.messages.length > 0)
  if (withMessages.length === 0) {
    return { text: 'אין פעילות חדשה בקבוצות שאתה עוקב אחריהן בטווח הזה.', items: [] }
  }

  const model = getModel()
  const priorityLabel = (p: number) => (p >= 2 ? 'קריטי' : p === 1 ? 'חשוב' : 'רגיל')

  const blocks = withMessages
    .map((g) => {
      const header = `=== קבוצה: ${g.name} (עדיפות: ${priorityLabel(g.priority)}, ${g.messages.length} הודעות) ===`
      return `${header}\n${formatLines(g.messages.slice(-120))}`
    })
    .join('\n\n')

  const orgBlock = await orgPromptBlock(blocks)
  const prompt = [
    ownerIdentityPrompt(),
    ...(orgBlock ? [orgBlock] : []),
    rangeLabel
      ? `You are giving the user a single briefing about their WhatsApp groups for exactly this period: ${rangeLabel} (Israel local time, timestamps shown as DD.MM, HH:MM). Only describe what happened in this period.`
      : 'You are giving the user a single briefing answering "what is happening right now in my WhatsApp groups".',
    'Write in natural spoken Hebrew (unless most messages are in English).',
    'Rank by importance: the user marked some groups as חשוב/קריטי — weight those higher, and weight bursts of activity higher.',
    'Connect related topics that span multiple groups (if the same event/person/subject appears in more than one group, say so).',
    'Flag anything that needs the user to respond or act. End with a one-line tail about quiet/low-signal groups if any.',
    'Do not invent facts not present in the messages.',
    '',
    'Respond in JSON only, no markdown fences, with this shape:',
    '{"narrative": "<the spoken-Hebrew briefing, a few short paragraphs>", "items": [{"group": "<exact group name>", "topic": "<one short Hebrew line: what is happening there now>"}]}',
    '',
    'Groups and messages:',
    blocks,
  ].join('\n')

  let narrative = ''
  const topicByName = new Map<string, string>()
  try {
    const result = await model.generateContent(prompt)
    const raw = result.response.text().trim()
    const jsonStr = raw.replace(/^```json?\s*/i, '').replace(/\s*```$/i, '').trim()
    const parsed = JSON.parse(jsonStr) as DigestJson
    narrative = typeof parsed.narrative === 'string' ? parsed.narrative.trim() : ''
    if (Array.isArray(parsed.items)) {
      for (const it of parsed.items) {
        if (it?.group && it?.topic) topicByName.set(String(it.group).trim(), String(it.topic).trim())
      }
    }
  } catch (err) {
    console.warn('[whatsapp-insights] digest JSON parse failed, falling back to text:', err)
    // Fall back to a plain-text second attempt without JSON.
    try {
      const result = await model.generateContent(
        prompt.replace(/Respond in JSON[\s\S]*?Groups and messages:/, 'Groups and messages:'),
      )
      narrative = result.response.text().trim()
    } catch (err2) {
      throw err2 instanceof Error ? err2 : new Error('Digest generation failed')
    }
  }

  if (!narrative) narrative = 'לא הצלחתי לנסח סיכום כרגע, נסה שוב.'

  const items: DigestItem[] = withMessages.map((g) => ({
    groupJid: g.groupJid,
    name: g.name,
    priority: g.priority,
    score: g.score,
    messageCount: g.messages.length,
    topic: topicByName.get(g.name.trim()) ?? null,
  }))

  return { text: narrative.slice(0, 60000), items }
}

export interface ClusterGroupInput {
  name: string
  messages: InsightMessage[]
}

/**
 * One friend-style briefing for an opt-in label cluster (duplicate facts collapsed).
 * Cluster name is whatever label the user configured — never a hardcoded list.
 */
export async function generateClusterSummary(
  clusterName: string,
  groups: ClusterGroupInput[],
): Promise<string> {
  const withMessages = groups.filter((g) => g.messages.length > 0)
  if (withMessages.length === 0) {
    return QUIET_DAY_BODY
  }

  const model = getModel()
  const blocks = withMessages
    .map((g) => `=== קבוצה: ${g.name} (${g.messages.length} הודעות) ===\n${formatLines(g.messages.slice(-120))}`)
    .join('\n\n')

  const orgBlock = await orgPromptBlock(blocks)
  const prompt = [
    ownerIdentityPrompt(),
    ...(orgBlock ? [orgBlock] : []),
    `A friend is briefing the user about several related WhatsApp groups that belong to the cluster "${clusterName}".`,
    'Write in natural spoken Hebrew (unless most messages are in English).',
    'Sound like a friend over coffee — not a report, no bullet points, no labels like "נושא:".',
    'Merge duplicate events that appear in more than one group; state shared facts once.',
    'Mention a source group name only when a fact appears in one group and not the others.',
    '4–8 short sentences. Do not invent facts not in the messages. Do not quote long excerpts.',
    'If nothing happened today, say exactly: היום לא קרה כלום.',
    '',
    'Groups and messages:',
    blocks,
  ].join('\n')

  const result = await model.generateContent(prompt)
  const body = result.response.text().trim()
  return (body || QUIET_DAY_BODY).slice(0, 1200)
}

export const DIGEST_NARRATIVE_FALLBACK = 'לא הצלחתי לנסח את הסיכום. נסה שוב.'

export interface DailyDigestModel {
  actions: { text: string; source: string }[]
  narrative: string
  /** True when a saved prompt owns headings/bullets; skip the JSON story renderer. */
  passthrough?: boolean
}

export type DigestPromptContract = 'json' | 'freeform'

export interface DailyDigestGroupPrompt {
  name: string
  label: string
  priority: number
  messages: InsightMessage[]
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export const DIGEST_JSON_CONTRACT = [
  'Respond in JSON only, no markdown fences, with this shape:',
  '{"actions":[{"text":"<one concrete thing the user must do, bring, approve, pay, confirm, or answer>","source":"<exact group name, or exact label name if the same ask appears in more than one group of that label>"}],"narrative":"<spoken Hebrew story, a few short sentences, under 900 characters>"}',
  'narrative is concise spoken prose. No bullets, no label headings. A sentence or two per active group, more only when something actually happened. A single emoji may start a group or event beat; no emoji chains. State a repeated event once. Do not mention a group that is not in the blocks below.',
  'Include an action only when the messages contain a request, an unanswered question, a deadline, or something to bring, approve, pay, or confirm.',
  'A decision already made with nothing left to do is not an action. If unsure, omit the action. Do not invent.',
  'Copy source exactly from a group name or label in the input.',
].join('\n')

const DIGEST_FREEFORM_CONTRACT = [
  'Write the briefing now in the format given above.',
  'Do not wrap the answer in JSON. Do not wrap it in markdown fences.',
  'Use only the groups listed below. Do not add a group that is not listed. Empty groups are already omitted.',
  'Do not invent facts that are not in the messages.',
].join('\n')

export function stripModelFence(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json|markdown|md|text)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
}

/** Saved-prompt replies are markdown. Unwrap JSON only if the model ignored that. */
export function parseFreeformDigestText(raw: string): string {
  const text = stripModelFence(raw)
  if (!text) return ''
  try {
    const parsed = JSON.parse(text) as { narrative?: unknown }
    const narrative = asText(parsed?.narrative)
    if (narrative) return narrative
  } catch {
    /* use the markdown/plain body */
  }
  return text
}

/** Instruction plus either the JSON contract or a freeform follow-through. Empty groups are left out. */
export function buildDailyDigestPrompt(
  instructions: string,
  groups: DailyDigestGroupPrompt[],
  options?: { contract?: DigestPromptContract; orgBlock?: string },
): string {
  const withMessages = groups.filter((g) => g.messages.length > 0)
  const priorityLabel = (p: number) => (p >= 2 ? 'קריטי' : p === 1 ? 'חשוב' : 'רגיל')
  const blocks = withMessages
    .map((g) => {
      const header = `=== קבוצה: ${g.name} | תווית: ${g.label} | עדיפות: ${priorityLabel(g.priority)} | ${g.messages.length} הודעות ===`
      return `${header}\n${formatLines(g.messages.slice(-40))}`
    })
    .join('\n\n')

  const contract = options?.contract === 'freeform' ? DIGEST_FREEFORM_CONTRACT : DIGEST_JSON_CONTRACT

  return [
    instructions.trim(),
    '',
    ownerIdentityPrompt(),
    ...(options?.orgBlock ? [options.orgBlock] : []),
    '',
    contract,
    '',
    'Groups and messages:',
    blocks,
  ].join('\n')
}

/**
 * One briefing over every followed group that had messages today.
 * JSON contract: the server owns the to-do block and clips the story.
 * Freeform: a saved prompt owns headings and bullets.
 */
export async function generateDailyDigestModel(
  groups: DailyDigestGroupPrompt[],
  instructions: string,
  options?: { contract?: DigestPromptContract },
): Promise<DailyDigestModel> {
  const withMessages = groups.filter((g) => g.messages.length > 0)
  if (withMessages.length === 0) {
    return { actions: [], narrative: '' }
  }

  const contract = options?.contract === 'freeform' ? 'freeform' : 'json'
  const model = getModel()
  const orgBlock = await orgPromptBlock(withMessages.map((g) => g.messages.map((m) => (m as { text?: string }).text ?? '').join('\n')).join('\n'))
  const prompt = buildDailyDigestPrompt(instructions, withMessages, { contract, orgBlock })
  const result = await model.generateContent(prompt)
  const raw = stripModelFence(result.response.text())

  if (contract === 'freeform') {
    const narrative = parseFreeformDigestText(raw)
    return {
      actions: [],
      narrative: narrative || DIGEST_NARRATIVE_FALLBACK,
      passthrough: true,
    }
  }

  let parsed: {
    actions?: { text?: unknown; source?: unknown }[]
    narrative?: unknown
  }
  try {
    parsed = JSON.parse(raw) as typeof parsed
  } catch {
    return { actions: [], narrative: DIGEST_NARRATIVE_FALLBACK }
  }

  const narrative = asText(parsed.narrative)
  if (!narrative) return { actions: [], narrative: DIGEST_NARRATIVE_FALLBACK }

  return {
    actions: (parsed.actions ?? [])
      .map((a) => ({ text: asText(a?.text), source: asText(a?.source) }))
      .filter((a) => a.text && a.source),
    narrative,
  }
}
