/**
 * docs/specs/voice-speaker-context-before-transcription.md — the transcription prompt carries
 * context and a *minimum* speaker count; the analysis prompt forbids merging speaker labels.
 * Gemini is always faked; no network.
 */
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { people, voiceRecordings } from '@ak-system/database'
import { getTestDb, resetDb } from '../test-utils'
import {
  buildTranscribePrompt,
  buildTranscriptionContext,
  processVoiceRecording,
  saveVoiceUpload,
  type TranscriptionContext,
} from './voice'
import { buildAnalysisPrompt, type AnalysisResult } from './meeting-analysis'

let voiceDir = ''
beforeAll(() => {
  voiceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-voice-ctx-'))
  process.env.VOICE_STORAGE_DIR = voiceDir
})
afterAll(() => {
  fs.rmSync(voiceDir, { recursive: true, force: true })
  delete process.env.VOICE_STORAGE_DIR
})

const NOW = new Date().toISOString()

const result: AnalysisResult = {
  hatName: 'Hat', topic: 'שיחה', mood: '', subtext: '', keyInsight: '', score: 5, scoreRationale: '',
  kaizenKeep: '', kaizenImprove: '', openQuestion: '', participants: [], actionItems: [],
}

beforeEach(async () => {
  await resetDb()
  await getTestDb().insert(people).values([
    { id: 'p_a', name: 'דנה לוי', role: 'PM', company: 'Acme', status: 'confirmed', source: 'manual', createdAt: NOW },
    { id: 'p_b', name: 'Omri Ben Simon', role: 'CTO', status: 'confirmed', source: 'manual', createdAt: NOW },
  ])
})

describe('buildTranscribePrompt', () => {
  it('is unchanged when there is no context', () => {
    const prompt = buildTranscribePrompt()
    expect(prompt).not.toContain('CONTEXT:')
    expect(prompt).not.toContain('SPEAKERS:')
    expect(buildTranscribePrompt({})).toBe(prompt)
  })

  it('lists people, meeting, project and org lines', () => {
    const prompt = buildTranscribePrompt({
      participants: [{ name: 'דנה לוי', role: 'PM', company: 'Acme' }],
      orgLines: ['דנה לוי (Acme): PM'],
      meetingTitle: 'סנכרון שבועי',
      projectName: 'Atlas',
    })
    expect(prompt).toContain('- דנה לוי, PM, Acme')
    expect(prompt).toContain('Meeting: סנכרון שבועי')
    expect(prompt).toContain('Project: Atlas')
    expect(prompt).toContain('Organisation context:')
  })

  it('states the speaker count as a minimum, never a cap', () => {
    const prompt = buildTranscribePrompt({ expectedSpeakers: 5 })
    expect(prompt).toContain('at least 5 people')
    expect(prompt).toContain('there may be more')
    expect(prompt).toContain('its own new "דובר N" label')
    expect(prompt).not.toMatch(/exactly \d|only \d+ (speakers|people)|there are \d+ speakers/i)
  })

  it('adds no count hint for one or unknown speakers', () => {
    expect(buildTranscribePrompt({ expectedSpeakers: 1 })).not.toContain('SPEAKERS:')
    expect(buildTranscribePrompt({ meetingTitle: 'x' })).not.toContain('SPEAKERS:')
  })
})

describe('buildTranscriptionContext / processVoiceRecording', () => {
  async function upload(personIds: string[]) {
    const { recordingId } = await saveVoiceUpload(getTestDb(), {
      audio: Buffer.from('x'), mimeType: 'audio/webm', durationSeconds: 600, consentConfirmed: true, personIds,
    })
    return recordingId
  }
  async function recording(id: string) {
    const [rec] = await getTestDb().select().from(voiceRecordings).where(eq(voiceRecordings.id, id))
    return rec
  }

  it('counts chosen people plus the owner as the minimum', async () => {
    const rec = await recording(await upload(['p_a', 'p_b']))
    const ctx = await buildTranscriptionContext(getTestDb(), rec)
    expect(ctx?.expectedSpeakers).toBe(3)
    expect(ctx?.participants?.map((p) => p.name).sort()).toEqual(['Omri Ben Simon', 'דנה לוי'])
  })

  it('returns no context when nobody was chosen', async () => {
    const rec = await recording(await upload([]))
    expect(await buildTranscriptionContext(getTestDb(), rec)).toBeUndefined()
  })

  it('passes the context to the transcriber before transcription', async () => {
    const id = await upload(['p_a'])
    let seen: TranscriptionContext | undefined
    await processVoiceRecording(getTestDb(), id, {
      transcribe: async (_audio, _mime, ctx) => {
        seen = ctx
        return JSON.stringify([{ speaker: 'דובר 1', start: 0, end: 2, text: 'שלום' }])
      },
      analyze: async () => result,
      attributeSpeakers: async () => ({}),
    })
    expect(seen?.expectedSpeakers).toBe(2)
    expect(seen?.participants?.[0].name).toBe('דנה לוי')
  })

  it('never throws when context building fails', async () => {
    const rec = await recording(await upload(['p_a']))
    const broken = new Proxy({}, { get: () => { throw new Error('boom') } })
    expect(await buildTranscriptionContext(broken as never, rec)).toBeUndefined()
  })
})

describe('buildAnalysisPrompt', () => {
  it('forbids merging distinct speaker labels and asks for "לא ודאי" when unsure', () => {
    const prompt = buildAnalysisPrompt({ transcriptText: 'דובר 1: היי', meetingTitle: 't', meetingDate: '2026-12-03' })
    expect(prompt).toContain('each distinct "דובר N" label')
    expect(prompt).toContain('לא ודאי')
  })
})
