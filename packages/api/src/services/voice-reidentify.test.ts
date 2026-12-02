import { beforeEach, describe, expect, it } from 'vitest'
import { and, eq } from 'drizzle-orm'
import {
  commitments,
  meetingAnalyses,
  meetingPeople,
  meetings,
  people,
  voiceRecordingPeople,
  voiceRecordings,
  voiceSpeakerIdentities,
  voiceTranscriptSegments,
} from '@ak-system/database'
import { createTestCaller, getTestDb } from '../test-utils'
import { identifySpeakers } from './voice-diarization'
import { refreshVoiceAnalysisAfterSpeakerResolution } from './voice'
import type { AnalysisResult } from './meeting-analysis'

const REC = 'vr_reid'
const MEET = 'm_reid'
const AN = 'an_reid'
const RAW = 'דובר 1: אני אשלח לך את ההצעה עד יום חמישי\nדובר 2: מעולה, ואני אבדוק את התקציב'

const analysisFor = (owner: string): AnalysisResult =>
  ({
    hatName: 'h', topic: 't', mood: 'm', subtext: 's', keyInsight: 'k', score: 5, scoreRationale: 'r',
    kaizenKeep: 'k', kaizenImprove: 'i', openQuestion: 'q', participants: [],
    actionItems: [{ content: 'לבדוק את התקציב', owner }],
  }) as unknown as AnalysisResult

describe('re-identifying a speaker', () => {
  const db = getTestDb()
  const now = '2026-12-02T10:00:00.000Z'

  beforeEach(async () => {
    await createTestCaller()
    await db.delete(commitments)
    await db.delete(voiceSpeakerIdentities)
    await db.delete(voiceTranscriptSegments)
    await db.delete(voiceRecordingPeople)
    await db.delete(voiceRecordings)
    await db.delete(meetingAnalyses)
    await db.delete(meetingPeople)
    await db.delete(meetings)
    await db.delete(people)
    await db.insert(people).values([
      { id: 'p_me_x', name: 'Alpir Kritzler', status: 'confirmed', source: 'manual', createdAt: now },
      { id: 'p_dana', name: 'דנה', status: 'confirmed', source: 'manual', createdAt: now },
      { id: 'p_omer', name: 'עומר', status: 'confirmed', source: 'manual', createdAt: now },
    ])
    await db.insert(meetings).values({ id: MEET, title: 'שיחה', date: '2026-12-02', createdAt: now, updatedAt: now } as never)
    await db.insert(meetingAnalyses).values({ id: AN, meetingId: MEET, source: 'voice', transcriptText: RAW, status: 'completed', actionItemsJson: '[]', createdAt: now, updatedAt: now } as never)
    await db.insert(voiceRecordings).values({
      id: REC, meetingId: MEET, analysisId: AN, audioPath: '/x', mimeType: 'audio/webm', sizeBytes: 1, duration: 10, consentConfirmedAt: now, transcriptText: RAW, status: 'completed', createdAt: now, updatedAt: now,
    } as never)
    await db.insert(voiceTranscriptSegments).values([
      { id: 's1', recordingId: REC, speakerLabel: 'דובר 1', startMs: 0, endMs: 3000, text: 'אני אשלח לך את ההצעה', createdAt: now },
      { id: 's2', recordingId: REC, speakerLabel: 'דובר 2', startMs: 3000, endMs: 6000, text: 'מעולה, ואני אבדוק את התקציב', createdAt: now },
    ] as never)
  })

  it('drops the wrongly named person and follows the correction through analysis and commitments', async () => {
    await identifySpeakers(db, { recordingId: REC, answers: [{ speakerLabel: 'דובר 2', personId: 'p_dana' }] })
    await db.insert(meetingPeople).values({ meetingId: MEET, personId: 'p_dana' })
    // Accepted earlier, while דובר 2 was still דנה.
    await db.insert(commitments).values({
      id: 'c_acc', personId: 'p_dana', owner: 'them', content: 'לבדוק את התקציב', source: 'voice', sourceId: MEET, status: 'accepted', taskId: null, createdAt: now, updatedAt: now,
    } as never)

    // The correction: דובר 2 is עומר, not דנה.
    await identifySpeakers(db, { recordingId: REC, answers: [{ speakerLabel: 'דובר 2', personId: 'p_omer' }] })
    const links = await db.select().from(voiceRecordingPeople).where(eq(voiceRecordingPeople.recordingId, REC))
    expect(links.map((l) => l.personId)).toEqual(['p_omer'])
    expect(await db.select().from(meetingPeople).where(and(eq(meetingPeople.meetingId, MEET), eq(meetingPeople.personId, 'p_dana')))).toHaveLength(0)

    const refreshed = await refreshVoiceAnalysisAfterSpeakerResolution(db, REC, {
      requireAllResolved: false,
      analyze: async (opts) => {
        expect(opts.transcriptText).toContain('עומר:')
        expect(opts.transcriptText).not.toContain('דנה:')
        return analysisFor('עומר')
      },
    })
    expect(refreshed).toBe(true)
    const rows = await db.select().from(commitments).where(eq(commitments.sourceId, MEET))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 'c_acc', status: 'accepted', personId: 'p_omer', owner: 'them' })
  })

  it('never changes an accepted commitment that already has an action item', async () => {
    const { tasks } = await import('@ak-system/database')
    await db.delete(tasks).where(eq(tasks.id, 't_reid'))
    await db.insert(tasks).values({ id: 't_reid', title: 'לבדוק את התקציב', createdAt: now, updatedAt: now } as never)
    await identifySpeakers(db, { recordingId: REC, answers: [{ speakerLabel: 'דובר 2', personId: 'p_dana' }] })
    await db.insert(commitments).values({
      id: 'c_task', personId: 'p_dana', owner: 'them', content: 'לבדוק את התקציב', source: 'voice', sourceId: MEET, status: 'accepted', taskId: 't_reid', createdAt: now, updatedAt: now,
    } as never)
    await identifySpeakers(db, { recordingId: REC, answers: [{ speakerLabel: 'דובר 2', personId: 'p_omer' }] })
    await refreshVoiceAnalysisAfterSpeakerResolution(db, REC, { requireAllResolved: false, analyze: async () => analysisFor('עומר') })
    const [kept] = await db.select().from(commitments).where(eq(commitments.id, 'c_task'))
    expect(kept).toMatchObject({ personId: 'p_dana', owner: 'them', status: 'accepted', taskId: 't_reid', content: 'לבדוק את התקציב' })
    await db.delete(commitments).where(eq(commitments.sourceId, MEET))
    await db.delete(tasks).where(eq(tasks.id, 't_reid'))
  })

  it('does not remove someone who was chosen before upload', async () => {
    await db.insert(voiceRecordingPeople).values({ recordingId: REC, personId: 'p_dana' })
    await identifySpeakers(db, { recordingId: REC, answers: [{ speakerLabel: 'דובר 2', personId: 'p_dana' }] })
    await identifySpeakers(db, { recordingId: REC, answers: [{ speakerLabel: 'דובר 2', personId: 'p_omer' }] })
    const ids = (await db.select().from(voiceRecordingPeople).where(eq(voiceRecordingPeople.recordingId, REC))).map((l) => l.personId).sort()
    expect(ids).toEqual(['p_dana', 'p_omer'])
  })

  it('refreshes again when a name is taken back to unknown', async () => {
    await identifySpeakers(db, { recordingId: REC, answers: [{ speakerLabel: 'דובר 2', personId: 'p_omer' }] })
    await refreshVoiceAnalysisAfterSpeakerResolution(db, REC, { requireAllResolved: false, analyze: async () => analysisFor('עומר') })
    await identifySpeakers(db, { recordingId: REC, answers: [{ speakerLabel: 'דובר 2', personId: null }] })
    let sawRaw = false
    const again = await refreshVoiceAnalysisAfterSpeakerResolution(db, REC, {
      requireAllResolved: false,
      analyze: async (opts) => {
        sawRaw = !opts.transcriptText.includes('עומר:')
        return analysisFor('')
      },
    })
    expect(again).toBe(true)
    expect(sawRaw).toBe(true)
  })
})
