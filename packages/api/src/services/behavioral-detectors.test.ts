import { beforeEach, describe, expect, it } from 'vitest'
import { meetingAnalyses, meetingPeople, meetings, people } from '@ak-system/database'
import { getTestDb, resetDb } from '../test-utils'
import { runBehavioralDetectors } from './behavioral-detectors'
import { selectBehavioralToPush } from './behavioral-push'
import { runDetectors, selectInsightsToPush } from './harness-reasoner'

const NOW = new Date()
const NOW_ISO = NOW.toISOString()
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString()

interface SeedOpts {
  score?: number
  self?: string[]
  person?: { personId: string | null; tag: string; quote: string; verified: boolean }[]
  actionItems?: unknown[]
  personId?: string
  version?: number
}

async function seed(id: string, ago: number, o: SeedOpts = {}) {
  const db = getTestDb()
  const meetingId = `m_${id}`
  const at = daysAgo(ago)
  await db.insert(meetings).values({ id: meetingId, title: `1:1 ${id}`, date: at.slice(0, 10), time: '10:00', createdAt: NOW_ISO, updatedAt: NOW_ISO })
  await db.insert(meetingPeople).values({ meetingId, personId: o.personId ?? 'p1' })
  await db.insert(meetingAnalyses).values({
    id,
    meetingId,
    source: 'voice',
    transcriptText: 'מילה '.repeat(400),
    score: o.score ?? 7,
    improveTags: JSON.stringify(o.self ?? []),
    personTags: JSON.stringify(o.person ?? []),
    actionItemsJson: JSON.stringify(o.actionItems ?? []),
    tagsVersion: o.version ?? 1,
    status: 'completed',
    createdAt: at,
    updatedAt: at,
  })
}

describe('behavioral detectors', () => {
  beforeEach(async () => {
    await resetDb()
    await getTestDb().insert(people).values({ id: 'p1', name: 'שני', status: 'confirmed', source: 'manual', createdAt: NOW_ISO })
  })

  it('stays silent under three conversations', async () => {
    await seed('a1', 10, { self: ['no_closure'] })
    await seed('a2', 5, { self: ['no_closure'] })
    const kinds = (await runBehavioralDetectors(getTestDb(), NOW)).map((d) => d.kind)
    expect(kinds).not.toContain('recurring_self_pattern')
  })

  it('flags a self pattern seen in three conversations with that person', async () => {
    await seed('a1', 20, { self: ['solutions_before_questions'] })
    await seed('a2', 10, { self: ['solutions_before_questions'] })
    await seed('a3', 3, { self: ['solutions_before_questions', 'interrupted'] })
    const out = await runBehavioralDetectors(getTestDb(), NOW)
    const d = out.find((x) => x.kind === 'recurring_self_pattern')!
    expect(d.personId).toBe('p1')
    expect(d.dedupeKey).toBe('recurring_self_pattern:p1:solutions_before_questions')
    expect(d.sources.filter((s) => s.kind === 'analysis')).toHaveLength(3)
  })

  it('ignores analyses older than 30 days and untagged ones', async () => {
    await seed('old1', 40, { self: ['no_closure'] })
    await seed('old2', 35, { self: ['no_closure'] })
    await seed('a3', 3, { self: ['no_closure'] })
    await seed('u1', 2, { self: ['no_closure'], version: 0 })
    expect(await runBehavioralDetectors(getTestDb(), NOW)).toEqual([])
  })

  it('person need resurfaced needs two verified quotes; unverified never count', async () => {
    const t = (verified: boolean) => [{ personId: 'p1', tag: 'overload', quote: 'אני לא עומדת בעומס הזה', verified }]
    await seed('a1', 12, { person: t(true) })
    await seed('a2', 4, { person: t(false) })
    expect((await runBehavioralDetectors(getTestDb(), NOW)).map((d) => d.kind)).not.toContain('person_need_resurfaced')
    await seed('a3', 2, { person: t(true) })
    const d = (await runBehavioralDetectors(getTestDb(), NOW)).find((x) => x.kind === 'person_need_resurfaced')!
    expect(d.body).toContain('אני לא עומדת בעומס הזה')
    expect(d.sources.some((s) => (s as { quote?: string }).quote)).toBe(true)
  })

  it('score decline needs three strictly falling scores', async () => {
    await seed('a1', 15, { score: 7 })
    await seed('a2', 8, { score: 6 })
    await seed('a3', 2, { score: 6 })
    expect((await runBehavioralDetectors(getTestDb(), NOW)).map((d) => d.kind)).not.toContain('score_decline')
    await getTestDb().delete(meetingAnalyses)
    await seed('b1', 15, { score: 8 })
    await seed('b2', 8, { score: 6 })
    await seed('b3', 2, { score: 5 })
    expect((await runBehavioralDetectors(getTestDb(), NOW)).map((d) => d.kind)).toContain('score_decline')
  })

  it('unclosed goal setting needs two open conversations with no action items', async () => {
    await seed('a1', 9, { self: ['vague_expectations'] })
    await seed('a2', 3, { self: ['no_closure'], actionItems: [{ text: 'x' }] })
    expect((await runBehavioralDetectors(getTestDb(), NOW)).map((d) => d.kind)).not.toContain('unclosed_goal_setting')
    await seed('a3', 1, { self: ['no_closure'] })
    expect((await runBehavioralDetectors(getTestDb(), NOW)).map((d) => d.kind)).toContain('unclosed_goal_setting')
  })

  it('a muted person gets nothing', async () => {
    const { people: peopleTable } = await import('@ak-system/database')
    const { eq } = await import('drizzle-orm')
    await getTestDb().update(peopleTable).set({ harnessBehavioral: false }).where(eq(peopleTable.id, 'p1'))
    for (const [i, ago] of [20, 10, 3].entries()) await seed(`a${i}`, ago, { self: ['no_closure'] })
    expect(await runBehavioralDetectors(getTestDb(), NOW)).toEqual([])
  })

  it('runDetectors includes them and the normal push never carries their text', async () => {
    for (const [i, ago] of [20, 10, 3].entries()) await seed(`a${i}`, ago, { self: ['no_closure'] })
    const all = await runDetectors(getTestDb(), NOW)
    expect(all.map((d) => d.kind)).toContain('recurring_self_pattern')
    expect(selectInsightsToPush([{ kind: 'recurring_self_pattern', severity: 'urgent', notifiedAt: null }])).toEqual([])
  })
})

describe('selectBehavioralToPush', () => {
  const row = (id: string, severity: string, personId: string | null = 'p1', notifiedAt: string | null = null) => ({
    id,
    kind: 'recurring_self_pattern',
    severity,
    personId,
    notifiedAt,
  })
  const sunday = new Date('2026-11-29T10:00:00+02:00')
  const monday = new Date('2026-11-30T10:00:00+02:00')
  const base = { urgentPushedToday: 0, blockedPersonIds: new Set<string>() }

  it('attention goes only in the Sunday digest, at most three', () => {
    const rows = [row('1', 'attention'), row('2', 'attention'), row('3', 'attention'), row('4', 'attention')]
    expect(selectBehavioralToPush(rows, { ...base, now: monday })).toEqual([])
    expect(selectBehavioralToPush(rows, { ...base, now: sunday }).map((r) => r.id)).toEqual(['1', '2', '3'])
  })

  it('not before 09:00 on Sunday', () => {
    const early = new Date('2026-11-29T03:00:00+02:00')
    expect(selectBehavioralToPush([row('1', 'attention')], { ...base, now: early })).toEqual([])
  })

  it('urgent: one per day', () => {
    const rows = [row('1', 'urgent'), row('2', 'urgent')]
    expect(selectBehavioralToPush(rows, { ...base, now: monday }).map((r) => r.id)).toEqual(['1'])
    expect(selectBehavioralToPush(rows, { ...base, now: monday, urgentPushedToday: 1 })).toEqual([])
  })

  it('skips pushed, blocked and non-behavioral rows', () => {
    const rows = [row('1', 'urgent', 'p1', '2026-11-01'), row('2', 'urgent', 'p2'), { ...row('3', 'urgent'), kind: 'reply_backlog' }]
    expect(selectBehavioralToPush(rows, { now: monday, urgentPushedToday: 0, blockedPersonIds: new Set(['p2']) })).toEqual([])
  })
})
