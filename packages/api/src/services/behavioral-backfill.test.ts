import { beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { meetingAnalyses, meetingPeople, meetings, people } from '@ak-system/database'
import { BEHAVIORAL_DAILY_TAG_CAP } from '@ak-system/types'
import { getTestDb, resetDb } from '../test-utils'
import { backfillAnalysisTags, taggedToday, type Tagger } from './behavioral-backfill'

const NOW = new Date()
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString()
const QUOTE = 'אני עושה המון דברים שאין עליהם קרדיט'
const LONG = `${QUOTE} ` + 'מילה '.repeat(400)

const tagger: Tagger = async () => ({
  improveTags: ['dismissed_topic', 'not_a_tag'],
  personTags: [{ personId: 'p1', tag: 'recognition_need', quote: QUOTE }],
})

async function seed(id: string, createdAt: string, extra: Partial<typeof meetingAnalyses.$inferInsert> = {}) {
  const db = getTestDb()
  const meetingId = `m_${id}`
  await db.insert(meetings).values({ id: meetingId, title: id, date: createdAt.slice(0, 10), time: '10:00', createdAt, updatedAt: createdAt })
  await db.insert(meetingPeople).values({ meetingId, personId: 'p1' })
  await db.insert(meetingAnalyses).values({
    id, meetingId, source: 'voice', transcriptText: LONG, status: 'completed', createdAt, updatedAt: createdAt, ...extra,
  })
}

describe('backfillAnalysisTags', () => {
  beforeEach(async () => {
    await resetDb()
    await getTestDb().insert(people).values({ id: 'p1', name: 'שני', status: 'confirmed', source: 'manual', createdAt: NOW.toISOString() })
  })

  it('tags only recent completed analyses, verifies quotes and is idempotent', async () => {
    const db = getTestDb()
    await seed('a_recent', daysAgo(3))
    await seed('a_old', daysAgo(40))
    await seed('a_short', daysAgo(3), { transcriptText: 'קצר' })

    const first = await backfillAnalysisTags(db, { now: NOW, tagger })
    expect(first.tagged).toBe(1)
    expect(first.remaining).toBe(0)

    const [row] = await db.select().from(meetingAnalyses).where(eq(meetingAnalyses.id, 'a_recent'))
    expect(JSON.parse(row!.improveTags!)).toEqual(['dismissed_topic'])
    expect(JSON.parse(row!.personTags!)[0]).toMatchObject({ personId: 'p1', tag: 'recognition_need', verified: true })
    expect(row!.tagsVersion).toBe(1)

    const [old] = await db.select().from(meetingAnalyses).where(eq(meetingAnalyses.id, 'a_old'))
    expect(old!.tagsVersion).toBe(0)

    expect((await backfillAnalysisTags(db, { now: NOW, tagger })).tagged).toBe(0)
  })

  it('respects the daily cap', async () => {
    const db = getTestDb()
    for (let i = 0; i < BEHAVIORAL_DAILY_TAG_CAP; i++) {
      await seed(`done_${i}`, daysAgo(2), { tagsVersion: 1, tagsAt: NOW.toISOString() })
    }
    await seed('waiting', daysAgo(2))
    expect(await taggedToday(db, NOW)).toBe(BEHAVIORAL_DAILY_TAG_CAP)
    const out = await backfillAnalysisTags(db, { now: NOW, tagger })
    expect(out).toMatchObject({ tagged: 0, remaining: 1, capLeft: 0 })
  })

  it('leaves an analysis untagged when the tagger fails', async () => {
    const db = getTestDb()
    await seed('flaky', daysAgo(1))
    const out = await backfillAnalysisTags(db, { now: NOW, tagger: async () => { throw new Error('503') } })
    expect(out.tagged).toBe(0)
    expect(out.remaining).toBe(1)
  })
})
