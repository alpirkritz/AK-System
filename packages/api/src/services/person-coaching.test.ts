import { beforeEach, describe, expect, it } from 'vitest'
import { meetingAnalyses, meetingPeople, meetings, people } from '@ak-system/database'
import { getTestDb, resetDb } from '../test-utils'
import { personCoaching, setPersonBehavioral } from './person-coaching'

const NOW = new Date()
const NOW_ISO = NOW.toISOString()

async function seed(id: string, ago: number) {
  const db = getTestDb()
  const at = new Date(Date.now() - ago * 86_400_000).toISOString()
  await db.insert(meetings).values({ id: `m_${id}`, title: id, date: at.slice(0, 10), time: '10:00', createdAt: NOW_ISO, updatedAt: NOW_ISO })
  await db.insert(meetingPeople).values({ meetingId: `m_${id}`, personId: 'p1' })
  await db.insert(meetingAnalyses).values({
    id, meetingId: `m_${id}`, source: 'voice', transcriptText: 'מילה '.repeat(400), score: 7,
    improveTags: JSON.stringify(['no_closure']), personTags: '[]', tagsVersion: 1, status: 'completed', createdAt: at, updatedAt: at,
  })
}

describe('personCoaching', () => {
  beforeEach(async () => {
    await resetDb()
    await getTestDb().insert(people).values({ id: 'p1', name: 'שני', status: 'confirmed', source: 'manual', createdAt: NOW_ISO })
  })

  it('reports n/3 under the minimum and counts tags above it', async () => {
    await seed('a1', 5)
    await seed('a2', 3)
    const few = await personCoaching(getTestDb(), 'p1', NOW)
    expect(few).toMatchObject({ insufficient: true, conversations: 2, minConversations: 3 })
    await seed('a3', 1)
    const enough = await personCoaching(getTestDb(), 'p1', NOW)
    expect(enough.insufficient).toBe(false)
    expect(enough.groups[0].selfTags[0]).toMatchObject({ tag: 'no_closure', count: 3 })
  })

  it('muting hides groups and insights', async () => {
    await seed('a1', 5)
    await setPersonBehavioral(getTestDb(), 'p1', false)
    const r = await personCoaching(getTestDb(), 'p1', NOW)
    expect(r).toMatchObject({ enabled: false, groups: [], insights: [] })
  })
})
