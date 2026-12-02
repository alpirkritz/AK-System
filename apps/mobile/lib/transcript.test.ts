import { describe, expect, it } from 'vitest'
import {
  formatTimestamp,
  groupTranscript,
  hasTranscriptGaps,
  orderSpeakerCandidates,
  promptSpeakers,
  speakerAnswers,
  transcriptToPlainText,
} from './transcript'

const seg = (speakerKey: string, speakerName: string | null, startMs: number, text: string) => ({ speakerKey, speakerName, startMs, text })

describe('transcript helpers', () => {
  it('formats timestamps with hours only when needed', () => {
    expect(formatTimestamp(0)).toBe('00:00')
    expect(formatTimestamp(65_400)).toBe('01:05')
    expect(formatTimestamp(3_725_000)).toBe('1:02:05')
  })

  it('merges consecutive segments of one speaker and prefers the resolved name', () => {
    const turns = groupTranscript([
      seg('דובר 1', 'אלפיר', 0, 'שלום'),
      seg('דובר 1', 'אלפיר', 2000, 'מה נשמע'),
      seg('דובר 2', null, 4000, 'טוב'),
    ])
    expect(turns).toEqual([
      { speaker: 'אלפיר', startMs: 0, text: 'שלום\nמה נשמע' },
      { speaker: 'דובר 2', startMs: 4000, text: 'טוב' },
    ])
    expect(transcriptToPlainText([seg('דובר 1', null, 0, 'א\nב')], null)).toBe('דובר 1: א ב')
    expect(transcriptToPlainText([], '  גולמי ')).toBe('גולמי')
  })

  it('detects a transcript with failed chunks', () => {
    expect(hasTranscriptGaps('דובר 1: היי\n[לא ניתן היה לתמלל את הקטע החל מ-10:00: timeout]')).toBe(true)
    expect(hasTranscriptGaps('דובר 1: היי')).toBe(false)
    expect(hasTranscriptGaps(null)).toBe(false)
  })

  const speakers = [
    { speakerLabel: 'דובר 1', state: 'confirmed', personId: 'me' },
    { speakerLabel: 'דובר 2', state: 'unknown', personId: null },
    { speakerLabel: 'דובר 3', state: 'auto', personId: 'p3' },
    { speakerLabel: 'דובר 4', state: 'unknown', personId: null },
  ]

  it('asks only about unknown and automatic speakers', () => {
    expect(promptSpeakers(speakers).map((s) => s.speakerLabel)).toEqual(['דובר 2', 'דובר 3', 'דובר 4'])
  })

  it('builds answers from picks and skips, leaving untouched speakers out', () => {
    expect(speakerAnswers(speakers, { 'דובר 2': 'p2', 'דובר 1': 'x' }, new Set(['דובר 4']))).toEqual([
      { speakerLabel: 'דובר 2', personId: 'p2' },
      { speakerLabel: 'דובר 4', personId: null },
    ])
    expect(speakerAnswers(speakers, {}, new Set())).toEqual([])
  })

  it('offers unassigned recording people first', () => {
    const directory = [{ id: 'me' }, { id: 'p2' }, { id: 'p3' }, { id: 'p9' }]
    const { suggested, rest } = orderSpeakerCandidates(directory, [{ id: 'me' }, { id: 'p2' }], speakers)
    expect(suggested.map((p) => p.id)).toEqual(['p2'])
    expect(rest.map((p) => p.id)).toEqual(['me', 'p3', 'p9'])
  })
})
