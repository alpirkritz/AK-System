import { beforeEach, describe, expect, it } from 'vitest'
import { harnessEdges, harnessNodes, meetingAnalyses, meetingPeople, meetings, people } from '@ak-system/database'
import { getTestDb, resetDb } from '../test-utils'
import { indexHarnessWorld } from './harness-context'

const NOW = new Date().toISOString()
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString()
const LONG = 'מילה '.repeat(400)

async function seedAnalysis(id: string, createdAt: string, opts: { transcript?: string; status?: string } = {}) {
  const db = getTestDb()
  const meetingId = `m_${id}`
  await db.insert(meetings).values({ id: meetingId, title: `1:1 ${id}`, date: createdAt.slice(0, 10), time: '10:00', createdAt: NOW, updatedAt: NOW })
  await db.insert(meetingPeople).values({ meetingId, personId: 'p1' })
  await db.insert(meetingAnalyses).values({
    id,
    meetingId,
    source: 'voice',
    transcriptText: opts.transcript ?? LONG,
    topic: 'שיחת 1:1',
    keyInsight: 'תובנה',
    score: 7,
    improveTags: JSON.stringify(['small_talk_long']),
    personTags: JSON.stringify([{ personId: 'p1', tag: 'recognition_need', quote: 'x', verified: true }]),
    tagsVersion: 1,
    status: opts.status ?? 'completed',
    createdAt,
    updatedAt: createdAt,
  })
}

describe('analysis nodes in the harness graph', () => {
  beforeEach(async () => {
    await resetDb()
    await getTestDb().insert(people).values({ id: 'p1', name: 'שני', status: 'confirmed', source: 'manual', createdAt: NOW })
  })

  it('indexes only completed, long-enough analyses inside the 30-day window', async () => {
    const db = getTestDb()
    await seedAnalysis('a_new', daysAgo(2))
    await seedAnalysis('a_old', daysAgo(45))
    await seedAnalysis('a_short', daysAgo(2), { transcript: 'קצר' })
    await seedAnalysis('a_pending', daysAgo(2), { status: 'pending' })

    const result = await indexHarnessWorld(db, { scopes: ['people', 'meetings', 'analyses'] })
    expect(result.byScope.analyses).toBe(1)

    const nodes = (await db.select().from(harnessNodes)).filter((n) => n.kind === 'analysis')
    expect(nodes.map((n) => n.entityId)).toEqual(['a_new'])
    expect(JSON.parse(nodes[0]!.attrs as string).improveTags).toEqual(['small_talk_long'])

    const edges = await db.select().from(harnessEdges)
    expect(edges.filter((e) => e.kind === 'ANALYZES')).toHaveLength(1)
    expect(edges.filter((e) => e.kind === 'ABOUT' && e.fromId.startsWith('analysis:'))).toHaveLength(1)
  })

  it('is idempotent on re-index', async () => {
    const db = getTestDb()
    await seedAnalysis('a1', daysAgo(1))
    await indexHarnessWorld(db, { scopes: ['people', 'meetings', 'analyses'] })
    const first = (await db.select().from(harnessNodes)).length
    await indexHarnessWorld(db, { scopes: ['people', 'meetings', 'analyses'] })
    expect((await db.select().from(harnessNodes)).length).toBe(first)
  })
})
