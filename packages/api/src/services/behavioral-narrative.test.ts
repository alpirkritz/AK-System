import { beforeEach, describe, expect, it } from 'vitest'
import { harnessInsights, meetingAnalyses, meetingPeople, meetings, people } from '@ak-system/database'
import { getTestDb, resetDb } from '../test-utils'
import { narrativeQuotesValid, weeklyNarrativeDrafts, type NarrativeWriter } from './behavioral-narrative'
import { reasonAndPersist } from './harness-reasoner'

const NOW = new Date()
const NOW_ISO = NOW.toISOString()
const QUOTE = 'אני לא עומדת בעומס הזה יותר'

async function seed(id: string, ago: number) {
  const db = getTestDb()
  const at = new Date(Date.now() - ago * 86_400_000).toISOString()
  await db.insert(meetings).values({ id: `m_${id}`, title: id, date: at.slice(0, 10), time: '10:00', createdAt: NOW_ISO, updatedAt: NOW_ISO })
  await db.insert(meetingPeople).values({ meetingId: `m_${id}`, personId: 'p1' })
  await db.insert(meetingAnalyses).values({
    id,
    meetingId: `m_${id}`,
    source: 'voice',
    transcriptText: 'מילה '.repeat(400),
    score: 7,
    improveTags: JSON.stringify(['no_closure']),
    personTags: JSON.stringify([{ personId: 'p1', tag: 'overload', quote: QUOTE, verified: true }]),
    actionItemsJson: '[]',
    tagsVersion: 1,
    status: 'completed',
    createdAt: at,
    updatedAt: at,
  })
}

describe('weekly narrative', () => {
  beforeEach(async () => {
    await resetDb()
    await getTestDb().insert(people).values({ id: 'p1', name: 'שני', status: 'confirmed', source: 'manual', createdAt: NOW_ISO })
    for (const [i, ago] of [20, 10, 3].entries()) await seed(`a${i}`, ago)
  })

  it('keeps a narrative whose quote was supplied and appears in the text', async () => {
    const writer: NarrativeWriter = async () => ({ text: `היא אמרה "${QUOTE}". כדאי לסגור עם החלטה.`, quotes: [QUOTE] })
    const drafts = await weeklyNarrativeDrafts(getTestDb(), NOW, writer)
    expect(drafts).toHaveLength(1)
    expect(drafts[0].kind).toBe('relationship_coaching')
    expect(drafts[0].personId).toBe('p1')
  })

  it('drops the whole narrative when a quote was not supplied', async () => {
    const writer: NarrativeWriter = async () => ({ text: 'היא אמרה "משפט שלא נאמר מעולם בשיחה"', quotes: ['משפט שלא נאמר מעולם בשיחה'] })
    expect(await weeklyNarrativeDrafts(getTestDb(), NOW, writer)).toEqual([])
  })

  it('does not call the writer again for the same week', async () => {
    let calls = 0
    const writer: NarrativeWriter = async () => {
      calls++
      return { text: 'סיכום קצר בלי ציטוט.', quotes: [] }
    }
    await reasonAndPersist(getTestDb(), NOW, { narrativeWriter: writer })
    await reasonAndPersist(getTestDb(), NOW, { narrativeWriter: writer })
    expect(calls).toBe(1)
    const open = await getTestDb().select().from(harnessInsights)
    expect(open.filter((r) => r.kind === 'relationship_coaching' && r.status === 'open')).toHaveLength(1)
  })

  it('narrativeQuotesValid rejects quotes missing from the text', () => {
    expect(narrativeQuotesValid({ text: 'טקסט', quotes: [QUOTE] }, [QUOTE])).toBe(false)
    expect(narrativeQuotesValid({ text: `א ${QUOTE} ב`, quotes: [QUOTE] }, [QUOTE])).toBe(true)
  })
})
