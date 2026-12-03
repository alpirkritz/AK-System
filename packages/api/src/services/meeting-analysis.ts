/**
 * Meeting transcript analysis service using Gemini with JSON schema.
 * Extracts mood, subtext, kaizen feedback, and action items from conversations.
 */

import { orgPromptBlock } from './org-chart'
import { GoogleGenerativeAI, type GenerationConfig } from '@google/generative-ai'
import { omitSelfParticipants, ownerIdentityPrompt } from './self-person'
import {
  BEHAVIORAL_TAGS_PROMPT,
  behavioralTagsSchema,
  isTaggable,
  normalizeBehavioralTags,
  type NormalizedBehavioralTags,
} from './behavioral-tags'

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

export interface AnalyzeTranscriptOptions {
  transcriptText: string
  meetingTitle: string
  meetingDate: string
  participantNames?: string[]
  /** Project name to give Gemini business context for action-item attribution. */
  projectName?: string
  /** CRM profiles of confirmed attendees. Gemini uses these as reference — it will not
   *  hard-map speaker labels to names without voice-diarization confirmation. */
  knownPeople?: { name: string; role?: string; company?: string }[]
  /** The People records this conversation is about (owner + chosen participants). When given, the
   *  model writes their canonical name and fills `personId` (docs/specs/recording-uses-chosen-people.md). */
  candidates?: AnalysisCandidate[]
}

export interface AnalysisCandidate {
  id: string
  name: string
  aliases?: string[]
  role?: string | null
  company?: string | null
}

export interface AnalysisParticipant {
  name: string
  confirmed: boolean
  /** A candidate id, or null for someone not on the candidate list. */
  personId?: string | null
  /** How the conversation referred to them, when it differs from `name`. Not stored. */
  spokenAs?: string
}

export interface AnalysisActionItem {
  content: string
  owner?: string
  /** The owner's candidate id, or null. */
  personId?: string | null
  /** How the conversation referred to the owner, when it differs from `owner`. Not stored. */
  ownerSpokenAs?: string
}

export interface AnalysisResult {
  hatName: string
  topic: string
  mood: string
  subtext: string
  keyInsight: string
  score: number
  scoreRationale: string
  kaizenKeep: string
  kaizenImprove: string
  openQuestion: string
  participants: AnalysisParticipant[]
  actionItems: AnalysisActionItem[]
  /** Verified behavioral tags; absent when the transcript is too short to tag. */
  behavioral?: NormalizedBehavioralTags
}

const GEMINI_JSON_SCHEMA_BASE = {
  type: 'object' as const,
  properties: {
    hatName: {
      type: 'string' as const,
      description: 'Selected analytical hat from the catalog',
    },
    topic: {
      type: 'string' as const,
      description: 'One-sentence summary of conversation focus',
    },
    mood: {
      type: 'string' as const,
      description: 'Professional descriptor of conversation atmosphere',
    },
    subtext: {
      type: 'string' as const,
      description: 'Hidden dynamics not explicitly stated',
    },
    keyInsight: {
      type: 'string' as const,
      description: 'Most important takeaway from the conversation',
    },
    score: {
      type: 'integer' as const,
      description: 'Quality rating from 1-10',
    },
    scoreRationale: {
      type: 'string' as const,
      description: 'Reasoning for the score',
    },
    kaizenKeep: {
      type: 'string' as const,
      description: 'What worked well that should be preserved',
    },
    kaizenImprove: {
      type: 'string' as const,
      description: 'What could be enhanced next time',
    },
    openQuestion: {
      type: 'string' as const,
      description: 'Thought-provoking question for reflection',
    },
    participants: {
      type: 'array' as const,
      items: {
        type: 'object' as const,
        properties: {
          name: { type: 'string' as const },
          confirmed: { type: 'boolean' as const },
        },
        required: ['name', 'confirmed'],
      },
    },
    actionItems: {
      type: 'array' as const,
      items: {
        type: 'object' as const,
        properties: {
          content: { type: 'string' as const },
          owner: { type: 'string' as const },
        },
        required: ['content'],
      },
    },
  },
  required: [
    'hatName',
    'topic',
    'mood',
    'subtext',
    'keyInsight',
    'score',
    'scoreRationale',
    'kaizenKeep',
    'kaizenImprove',
    'openQuestion',
    'participants',
    'actionItems',
  ],
}

/** `personId` restricted to the candidate ids (or null) — Gemini can't name an id that isn't there. */
function personIdSchema(candidateIds: string[]) {
  return candidateIds.length
    ? { type: 'string' as const, format: 'enum' as const, enum: candidateIds, nullable: true }
    : { type: 'string' as const, nullable: true }
}

export function analysisResponseSchema(candidates: AnalysisCandidate[] = []) {
  const tagProps = behavioralTagsSchema(candidates.map((c) => c.id))
  if (candidates.length === 0) {
    return { ...GEMINI_JSON_SCHEMA_BASE, properties: { ...GEMINI_JSON_SCHEMA_BASE.properties, ...tagProps } }
  }
  const personId = personIdSchema(candidates.map((c) => c.id))
  const spoken = { type: 'string' as const, description: 'How the conversation referred to this person, if different from the canonical name' }
  return {
    ...GEMINI_JSON_SCHEMA_BASE,
    properties: {
      ...GEMINI_JSON_SCHEMA_BASE.properties,
      ...tagProps,
      participants: {
        type: 'array' as const,
        items: {
          type: 'object' as const,
          properties: {
            name: { type: 'string' as const },
            confirmed: { type: 'boolean' as const },
            personId,
            spokenAs: spoken,
          },
          required: ['name', 'confirmed'],
        },
      },
      actionItems: {
        type: 'array' as const,
        items: {
          type: 'object' as const,
          properties: {
            content: { type: 'string' as const },
            owner: { type: 'string' as const },
            personId,
            ownerSpokenAs: spoken,
          },
          required: ['content'],
        },
      },
    },
  }
}

function candidatesBlock(candidates: AnalysisCandidate[] | undefined): string {
  if (!candidates?.length) return ''
  const lines = candidates.map((c) => {
    const parts = [`id=${c.id}`, `name="${c.name}"`]
    if (c.aliases?.length) parts.push(`also known as: ${c.aliases.map((a) => `"${a}"`).join(', ')}`)
    if (c.role) parts.push(`role: ${c.role}`)
    if (c.company) parts.push(`company: ${c.company}`)
    return `  - ${parts.join('; ')}`
  })
  return `\n\nPEOPLE IN THIS CONVERSATION (People records chosen before the recording):\n${lines.join('\n')}\n\nNAME RULE: whenever the conversation refers to one of these people in any form — first name only, nickname, the other script (e.g. "עומרי" means "Omri Ben Simon"), or a speaker line already carrying their name — write their exact canonical "name" from this list in participants[].name / actionItems[].owner, and fill personId with their id. Put the form the conversation used in spokenAs / ownerSpokenAs when it differs. Never invent people who are not on this list. Someone who is not on the list keeps the name as spoken, with personId null.`
}

export function buildAnalysisPrompt(options: AnalyzeTranscriptOptions, orgBlock = ''): string {
  const { transcriptText, meetingTitle, meetingDate, participantNames, projectName, knownPeople, candidates } = options

  const participantsNote = participantNames?.length
    ? `\n\nKnown participants from the meeting record: ${participantNames.join(', ')}`
    : ''

  // Build an enriched context block when CRM data is available.
  const contextLines: string[] = []
  if (projectName) {
    contextLines.push(`Project: ${projectName}`)
  }
  if (knownPeople?.length) {
    const profiles = knownPeople
      .map((p) => {
        const parts = [p.name]
        if (p.role) parts.push(p.role)
        if (p.company) parts.push(p.company)
        return parts.join(', ')
      })
      .join('\n  - ')
    contextLines.push(`Confirmed attendees from CRM:\n  - ${profiles}`)
  }
  const contextBlock = contextLines.length
    ? `\n\nCONTEXT (confirmed before recording started):\n${contextLines.join('\n')}\n\nUse this context to enrich attribution and action-item ownership. Do NOT hard-assign speaker labels to names — speaker identification is handled separately.`
    : ''

  return `${ownerIdentityPrompt()}${orgBlock}

You are a conversation analyst. Analyze the following meeting transcript and provide deep qualitative insights.

Meeting: ${meetingTitle}
Date: ${meetingDate}${participantsNote}${contextBlock}${candidatesBlock(candidates)}

ANALYTICAL HATS CATALOG:
1. McKinsey + Tech Innovation — Strategy, digital transformation, organizational change
2. Clinical Psychology — Interpersonal dynamics, conflict resolution, emotional intelligence
3. Product Management — User needs, prioritization, trade-offs, roadmap decisions
4. Sales & Negotiation — Persuasion tactics, objection handling, deal structure
5. Executive Coaching — Leadership presence, decision quality, stakeholder management
6. Engineering Deep Dive — Technical accuracy, design patterns, architectural trade-offs
7. Default (General Business) — General business discussion, no specialized lens applies

INSTRUCTIONS:

1. HAT SELECTION: Read the first 500 words and select the most appropriate analytical hat from the catalog above.

2. CORE ANALYSIS:
   - topic: One-sentence summary of the conversation's main subject
   - mood: Professional descriptor of the atmosphere (e.g., "focused and collaborative", "tense with urgency")
   - subtext: Hidden dynamics beneath the surface (power dynamics, implicit conflicts, unspoken assumptions)
   - keyInsight: The most important non-obvious takeaway

3. SCORING: Rate the conversation quality 1-10 based on clarity, productivity, engagement, follow-through, and alignment. Provide a 1-2 sentence rationale.

4. KAIZEN FEEDBACK:
   - kaizenKeep: 1-2 specific practices that worked well
   - kaizenImprove: 1-2 actionable improvements for next time

5. PARTICIPANTS: List the other people only. The owner recorded this conversation and is already in it — never include Alpir, אלפיר, Alpir Kritzler, or אלפיר קריצלר. Mark confirmed: true if that other person's name is explicitly stated, false if inferred.

6. ACTION ITEMS: Extract explicit commitments and next steps. Include the owner when the transcript makes it clear${candidates?.length ? ' — as the canonical name from PEOPLE IN THIS CONVERSATION when the owner is one of them' : ''}.

7. OPEN QUESTION: Formulate one strategic, open-ended question for the user to reflect on.${isTaggable(transcriptText) ? BEHAVIORAL_TAGS_PROMPT : ''}

SPEAKER LABELS: each distinct "דובר N" label in the transcript is a different person. Never write "same speaker", "אותו הדובר" or "אותו דובר" to equate labels, and do not collapse several labels into one person. When you cannot tell who said or owns something, say "לא ודאי" instead of guessing or merging.

QUALITY STANDARDS:
- Be specific and evidence-based (not vague or generic)
- Keep feedback constructive and actionable
- Match the transcript's primary language (Hebrew or English)
- Do not invent information not present in the transcript

---

TRANSCRIPT:

${transcriptText}

---

Analyze the conversation and return your analysis in the specified JSON format.`
}

export async function analyzeTranscript(options: AnalyzeTranscriptOptions): Promise<AnalysisResult> {
  const { transcriptText } = options

  // Validation
  if (!transcriptText || transcriptText.trim().length < 100) {
    throw new Error('Transcript too short for meaningful analysis (minimum 100 words)')
  }

  // Initialize Gemini
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY not configured')
  }

  const genAI = new GoogleGenerativeAI(apiKey)
  const modelId = geminiModelId()
  
  const model = genAI.getGenerativeModel({
    model: modelId,
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: analysisResponseSchema(options.candidates) as never,
      ...geminiGenerationConfig(),
    },
  })

  const orgBlock = await orgPromptBlock(
    [options.meetingTitle, ...(options.participantNames ?? []), ...(options.candidates ?? []).flatMap((c) => [c.name, ...(c.aliases ?? [])]), options.transcriptText].join('\n'),
  )
  const prompt = buildAnalysisPrompt(options, orgBlock)

  try {
    const result = await model.generateContent(prompt)
    const response = result.response
    const text = response.text()

    if (!text) {
      throw new Error('Empty response from Gemini')
    }

    const analysis = JSON.parse(text) as AnalysisResult

    // Validate required fields
    if (!analysis.hatName || !analysis.topic || !analysis.mood) {
      throw new Error('Incomplete analysis response from Gemini')
    }

    // Ensure score is within bounds
    if (analysis.score < 1 || analysis.score > 10) {
      analysis.score = Math.max(1, Math.min(10, analysis.score))
    }

    analysis.participants = omitSelfParticipants(analysis.participants ?? [])
    analysis.behavioral = isTaggable(transcriptText)
      ? normalizeBehavioralTags(analysis as never, transcriptText, (options.candidates ?? []).map((c) => c.id))
      : undefined
    return analysis
  } catch (error) {
    if (error instanceof Error) {
      throw new Error(`Analysis failed: ${error.message}`)
    }
    throw new Error('Analysis failed with unknown error')
  }
}

export { derivePriorityFromContext } from '../lib/task-priority'
