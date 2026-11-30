/**
 * Specs: docs/specs/harness-sources-and-coverage.md (phase 3) and docs/specs/harness-new-insights.md (phase 4).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import {
  commitments,
  financeTransactions,
  harnessEdges,
  harnessInsights,
  harnessNodes,
  harnessRuns,
  meetingPeople,
  meetings,
  people,
  personEmailThreads,
  personExternalIds,
  salesDocumentPayments,
  salesDocuments,
  slackChannels,
  slackMembers,
  slackMessages,
  tasks,
  teamsChats,
  teamsMessages,
  userSettings,
  vatEntries,
  whatsappDmMessages,
  workspaces,
} from '@ak-system/database'
import { createTestCaller, getTestDb, resetDb } from '../test-utils'
import { indexHarnessWorld, reconcileHarnessGraph } from './harness-context'
import { changeDetectorMode, detectorStats, judgeShadowInsight, promotionBlock, setDetectorMode, visibleMedian } from './harness-feedback'
import { renderHarnessHeader } from './harness-header'
import { pruneClosedMaterial } from './harness-lifecycle'
import { digestDue } from './harness-push-policy'
import { listOpenInsights, persistInsights, reasonAndPersist, runDetectorsDetailed, type HarnessInsightDraft } from './harness-reasoner'
import { checkSources, markSourceFailed, markSourceOk, readSources, readSourceStates, type HarnessSource, type SourceStates } from './harness-sources'
import { loadAttention } from './relationship-attention'

const NOW = new Date()
const NOW_ISO = NOW.toISOString()
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const ago = (days: number) => new Date(Date.now() - days * 86_400_000)
const msAgo = (days: number) => Date.now() - days * 86_400_000

async function resetAll() {
  await resetDb()
  const db = getTestDb()
  await db.delete(salesDocumentPayments)
  await db.delete(salesDocuments)
  await db.delete(financeTransactions)
  await db.delete(vatEntries)
  await db.delete(teamsMessages)
  await db.delete(teamsChats)
}

async function seedPerson(id = 'p1', name = 'דנה', extra: Partial<typeof people.$inferInsert> = {}) {
  await getTestDb().insert(people).values({ id, name, status: 'confirmed', source: 'manual', createdAt: NOW_ISO, ...extra })
}

/** Overwrite the freshness of some sources; the rest stay freshly synced. */
async function setSources(states: Partial<Record<HarnessSource, 'stale' | 'never'>>) {
  const db = getTestDb()
  const [row] = await db.select({ raw: userSettings.harnessSourceStamps }).from(userSettings).where(eq(userSettings.id, 'default'))
  const stamps = JSON.parse(row.raw ?? '{}') as Record<string, unknown>
  for (const [source, state] of Object.entries(states)) {
    if (state === 'never') delete stamps[source]
    else stamps[source] = { lastOkAt: ago(30).toISOString(), lastAttemptAt: NOW_ISO, lastError: 'bridge offline' }
  }
  await db.update(userSettings).set({ harnessSourceStamps: JSON.stringify(stamps) }).where(eq(userSettings.id, 'default'))
}

const record = async (name: string) => (await runDetectorsDetailed(getTestDb())).records.find((r) => r.name === name)

describe('source freshness', () => {
  beforeEach(resetAll)

  it('a source is ok after a success, ages into stale, and is "never" before its first sync', async () => {
    const db = getTestDb()
    await db.update(userSettings).set({ harnessSourceStamps: null }).where(eq(userSettings.id, 'default'))
    expect((await readSourceStates(db)).whatsapp).toBe('never')

    await markSourceOk(db, 'whatsapp', ago(0.5))
    expect((await readSourceStates(db)).whatsapp).toBe('ok')
    // WhatsApp may be quiet for a day; after that the harness is blind there.
    expect((await readSourceStates(db, new Date(Date.now() + 2 * 86_400_000))).whatsapp).toBe('stale')
    // The Mac-bridge sources get three days.
    await markSourceOk(db, 'slack', ago(2))
    expect((await readSourceStates(db)).slack).toBe('ok')
  })

  it('a failed sync keeps the last success, so the source ages instead of resetting', async () => {
    const db = getTestDb()
    await markSourceOk(db, 'gmail', ago(1))
    await markSourceFailed(db, 'gmail', 'work@x.com: invalid_grant')
    const gmail = (await readSources(db)).find((s) => s.source === 'gmail')
    expect(gmail).toMatchObject({ state: 'stale', lastError: 'work@x.com: invalid_grant' })
    expect(gmail?.lastOkAt).toBe(ago(1).toISOString().slice(0, 19) + gmail!.lastOkAt!.slice(19))
  })

  it('decides per detector: stale is "blind", never-seen is "not set up"', () => {
    const all = (state: 'ok' | 'stale' | 'never'): SourceStates =>
      ({ calendar: state, gmail: state, outlook_mail: state, slack: state, teams: state, whatsapp: state, notion: state, bank: state })
    expect(checkSources({ requires: ['calendar'] }, all('ok'))).toEqual({ run: true })
    expect(checkSources({ requires: ['calendar'] }, all('stale'))).toMatchObject({ run: false, status: 'skipped_dependency' })
    expect(checkSources({ requires: ['bank'] }, all('never'))).toMatchObject({ run: false, status: 'not_configured' })
    // One fresh mail source is enough.
    expect(checkSources({ requiresAny: ['gmail', 'outlook_mail'] }, { ...all('stale'), outlook_mail: 'ok' })).toEqual({ run: true })
    expect(checkSources({ requiresAny: ['gmail', 'outlook_mail'] }, all('stale'))).toMatchObject({ run: false, status: 'skipped_dependency' })
    // An optional source never stops a detector.
    expect(checkSources({ optional: ['slack'] }, all('stale'))).toEqual({ run: true })
  })

  it('a detector whose required source is stale says "unknown" and retires nothing', async () => {
    const db = getTestDb()
    await persistInsights(db, [{
      kind: 'calendar_overload', title: 'חפיפה', body: 'ב', severity: 'urgent', score: 0.85, personId: null, sources: [],
      dedupeKey: `calendar_overload:${day(0)}`, ttlDays: 1,
    }])
    await setSources({ calendar: 'stale' })
    const result = await reasonAndPersist(db)
    expect(result.status).toBe('partial')
    expect(result.detectors.find((d) => d.name === 'calendar_overload')).toMatchObject({ status: 'skipped_dependency', error: 'calendar: stale' })
    expect((await db.select().from(harnessInsights))[0].status).toBe('open')
  })

  it('a detector whose source was never set up is not_configured, and the run is still ok', async () => {
    await setSources({ bank: 'never' })
    const result = await reasonAndPersist(getTestDb())
    expect(result.detectors.find((d) => d.name === 'spend_spike_vs_meetings')).toMatchObject({ status: 'not_configured' })
    expect(result.status).toBe('ok')
  })

  it('reply_backlog on a stale channel still counts what it has, as a lower bound, and says what it could not check', async () => {
    const db = getTestDb()
    await seedPerson()
    for (const id of ['t1', 't2', 't3']) {
      await db.insert(personEmailThreads).values({
        id, personId: 'p1', gmailThreadId: `me@x.com::${id}`, accountEmail: 'me@x.com', subject: 'תקציב', from: 'Dana <dana@x.com>',
        to: 'me@x.com', date: ago(5).toISOString(), snippet: 'אפשר לשלוח?', messageCount: 1, lastSyncedAt: NOW_ISO, createdAt: NOW_ISO,
      })
    }
    await setSources({ slack: 'stale' })
    const run = await runDetectorsDetailed(db)
    const card = run.drafts.find((d) => d.kind === 'reply_backlog')
    expect(card?.title).toBe('לפחות 3 שיחות מחכות לתשובה')
    expect(card?.body).toContain('לא נבדק: Slack')
    expect(run.kindStatus.get('reply_backlog')).toEqual({ ok: true, truncated: true })
  })

  it('tells the agent which sources are stale', () => {
    const text = renderHarnessHeader({
      insights: [], indexedAt: NOW_ISO, reasonedAt: NOW_ISO,
      staleSources: [{ source: 'whatsapp', lastOkAt: ago(3).toISOString() }],
    })
    expect(text).toContain('מקורות לא מעודכנים: whatsapp')
    expect(text).toContain('אל תאמר שמישהו לא כתב')
  })
})

describe('contact coverage', () => {
  beforeEach(async () => {
    await resetAll()
    await seedPerson('p1', 'דנה', { contactFrequencyDays: 7 })
  })

  async function linkSlack(lastMessageDaysAgo: number) {
    const db = getTestDb()
    await db.insert(personExternalIds).values({
      id: 'x1', personId: 'p1', provider: 'slack', accountKey: 'T1', externalId: 'U_DANA', createdAt: NOW_ISO, updatedAt: NOW_ISO,
    })
    await db.insert(slackChannels).values({
      id: 'sc1', teamId: 'T1', channelId: 'D1', name: 'dm', kind: 'dm', memberIds: JSON.stringify(['U_DANA']), updatedAt: NOW_ISO,
    })
    await db.insert(slackMessages).values({
      id: 's1', teamId: 'T1', channelId: 'D1', slackTs: 's1', userId: 'U_ME', userName: 'me', text: 'hi',
      ts: msAgo(lastMessageDaysAgo), createdAt: NOW_ISO,
    })
  }
  const attention = async () => (await loadAttention(getTestDb(), { personIds: ['p1'] })).get('p1')!

  it('a Slack DM is contact, and Slack is a covered channel while its source is fresh', async () => {
    await linkSlack(1)
    const a = await attention()
    expect(a.lastContact).toMatchObject({ channel: 'slack' })
    expect(a.coverage).toEqual(['slack'])
    expect(a.canClaimSilence).toBe(true)
  })

  it('the same channel with a stale source is blind: no quiet days, no "quiet" reason', async () => {
    await linkSlack(40)
    await setSources({ slack: 'stale' })
    const a = await attention()
    expect(a.coverage).toEqual([])
    expect(a.blindChannels).toEqual(['slack'])
    expect(a.canClaimSilence).toBe(false)
    expect(a.quietDays).toBeNull()
    expect(a.reasons).not.toContain('quiet')
  })

  it('with no channel at all, three meetings stand in for one; a single meeting does not', async () => {
    const db = getTestDb()
    const meet = async (id: string, daysAgo: number) => {
      await db.insert(meetings).values({ id, title: id, date: day(-daysAgo), time: '10:00', createdAt: NOW_ISO, updatedAt: NOW_ISO })
      await db.insert(meetingPeople).values({ meetingId: id, personId: 'p1' })
    }
    await meet('m1', 60)
    expect((await attention()).canClaimSilence).toBe(false)
    await meet('m2', 80)
    await meet('m3', 100)
    const a = await attention()
    expect(a.coverage).toEqual([])
    expect(a.canClaimSilence).toBe(true)
    expect(a.quietDays).toBe(60)
  })

  it('silent_before_meeting does not fire for someone the owner wrote to on Slack yesterday', async () => {
    const db = getTestDb()
    await db.insert(meetings).values({ id: 'm_up', title: 'סטטוס', date: day(2), time: '10:00', createdAt: NOW_ISO, updatedAt: NOW_ISO })
    await db.insert(meetingPeople).values({ meetingId: 'm_up', personId: 'p1' })
    await db.insert(whatsappDmMessages).values({
      id: 'w1', personId: 'p1', whatsappJid: 'p1@s.whatsapp.net', waMessageId: 'w1', fromMe: false, text: 'x', ts: msAgo(30), createdAt: NOW_ISO,
    })
    const silent = async () => (await runDetectorsDetailed(db)).drafts.find((d) => d.kind === 'silent_before_meeting')
    expect(await silent()).toBeDefined() // 30 days on WhatsApp, weekly rhythm
    await linkSlack(1)
    expect(await silent()).toBeUndefined()
  })

  it('silent_before_meeting says nothing about a person it cannot see', async () => {
    const db = getTestDb()
    await db.insert(meetings).values({ id: 'm_up', title: 'סטטוס', date: day(2), time: '10:00', createdAt: NOW_ISO, updatedAt: NOW_ISO })
    await db.insert(meetingPeople).values({ meetingId: 'm_up', personId: 'p1' })
    await db.insert(whatsappDmMessages).values({
      id: 'w1', personId: 'p1', whatsappJid: 'p1@s.whatsapp.net', waMessageId: 'w1', fromMe: false, text: 'x', ts: msAgo(30), createdAt: NOW_ISO,
    })
    await setSources({ whatsapp: 'stale' })
    expect((await runDetectorsDetailed(db)).drafts.find((d) => d.kind === 'silent_before_meeting')).toBeUndefined()
  })

  it('Teams counts once a message arrives: by sender address, or in a chat with one unmistakable member', async () => {
    const db = getTestDb()
    expect((await attention()).lastContact).toBeNull()
    await db.insert(teamsChats).values({ id: 'tc1', chatId: 'chat1', chatType: 'oneOnOne', memberNames: JSON.stringify(['דנה']), updatedAt: NOW_ISO })
    await db.insert(teamsMessages).values({ id: 'tm1', chatId: 'chat1', fromName: 'me', text: 'x', ts: msAgo(2), createdAt: NOW_ISO })
    const a = await attention()
    expect(a.lastContact).toMatchObject({ channel: 'teams' })
    expect(a.coverage).toContain('teams')
  })
})

describe('delivery', () => {
  beforeEach(resetAll)
  const settings = { quietStart: '22:00', quietEnd: '07:00' }
  const local = (hhmm: string) => new Date(`2026-11-30T${hhmm}:00+02:00`)

  it('the digest goes once a day, not before nine, and after a late end of quiet hours', () => {
    expect(digestDue(local('08:30'), settings, null)).toBe(false)
    expect(digestDue(local('09:00'), settings, null)).toBe(true)
    expect(digestDue(local('15:00'), settings, '2026-11-30')).toBe(false)
    expect(digestDue(local('15:00'), settings, '2026-11-29')).toBe(true)
    expect(digestDue(local('09:30'), { quietStart: '23:00', quietEnd: '10:00' }, null)).toBe(false)
    expect(digestDue(local('10:00'), { quietStart: '23:00', quietEnd: '10:00' }, null)).toBe(true)
  })

  it('what may be pushed is every open live card, not only the one the dashboard shows per person', async () => {
    const db = getTestDb()
    await seedPerson()
    const card = (kind: string, severity: 'attention' | 'urgent', score: number): HarnessInsightDraft => ({
      kind, title: kind, body: 'ב', severity, score, personId: 'p1', sources: [], dedupeKey: `${kind}:p1`, ttlDays: 7,
    })
    await persistInsights(db, [card('cooling_with_open_loop', 'urgent', 0.9), card('stale_commitment', 'urgent', 0.5)])
    expect(await listOpenInsights(db)).toHaveLength(1)
    expect((await listOpenInsights(db, { cuts: false })).map((i) => i.kind).sort()).toEqual(['cooling_with_open_loop', 'stale_commitment'])
  })
})

describe('world model', () => {
  beforeEach(async () => {
    await resetAll()
    await seedPerson()
  })

  it('reconcile removes the node and edges of a commitment that was closed, and keeps the rest', async () => {
    const db = getTestDb()
    await db.insert(commitments).values([
      { id: 'c_live', personId: 'p1', owner: 'me', content: 'חי', source: 'whatsapp_dm', status: 'accepted', createdAt: NOW_ISO, updatedAt: NOW_ISO },
      { id: 'c_gone', personId: 'p1', owner: 'me', content: 'נסגר', source: 'whatsapp_dm', status: 'accepted', createdAt: NOW_ISO, updatedAt: NOW_ISO },
    ])
    await indexHarnessWorld(db)
    await db.update(commitments).set({ status: 'done' }).where(eq(commitments.id, 'c_gone'))

    const result = await reconcileHarnessGraph(db)
    expect(result.nodesDeleted).toBe(1)
    expect(result.edgesDeleted).toBeGreaterThanOrEqual(1)
    const ids = (await db.select({ id: harnessNodes.id }).from(harnessNodes)).map((n) => n.id)
    expect(ids).toContain('commitment:c_live')
    expect(ids).not.toContain('commitment:c_gone')
    const edges = await db.select().from(harnessEdges)
    expect(edges.every((e) => ids.includes(e.fromId) && ids.includes(e.toId))).toBe(true)
  })

  it('forgets closed items that no longer exist, so "enough new items" is measured against real ones', async () => {
    const db = getTestDb()
    await db.insert(commitments).values({
      id: 'c_real', personId: 'p1', owner: 'me', content: 'x', source: 'whatsapp_dm', status: 'done', createdAt: NOW_ISO, updatedAt: NOW_ISO,
    })
    await db.insert(harnessInsights).values({
      id: 'h1', kind: 'proposed_commitment_pile', title: 't', body: 'b', severity: 'attention', score: 0.5, status: 'dismissed',
      closedBy: 'owner', closedMaterialKey: JSON.stringify(['commitment:c_real', 'commitment:c_deleted', 'day:2026-11-30']),
      dedupeKey: 'proposed_commitment_pile', generatedAt: NOW_ISO, createdAt: NOW_ISO, updatedAt: NOW_ISO,
    })
    expect(await pruneClosedMaterial(db)).toBe(1)
    const [row] = await db.select().from(harnessInsights)
    // Ids of kinds that cannot be checked are left alone.
    expect(JSON.parse(row.closedMaterialKey ?? '[]')).toEqual(['commitment:c_real', 'day:2026-11-30'])
  })
})

// ─── Phase 4 ───────────────────────────────────────────────────────────────

const drafts = async (kind: string) => (await runDetectorsDetailed(getTestDb())).drafts.filter((d) => d.kind === kind)

describe('N1 — promise_task_stalled', () => {
  beforeEach(async () => {
    await resetAll()
    await seedPerson()
  })

  async function seed(taskStatus: string, taskUpdatedDaysAgo: number, extra: Partial<typeof commitments.$inferInsert> = {}, workspaceId: string | null = null) {
    const db = getTestDb()
    const at = ago(taskUpdatedDaysAgo).toISOString()
    await db.insert(tasks).values({ id: 't1', title: 'הצעת מחיר', status: taskStatus, workspaceId, createdAt: at, updatedAt: at })
    await db.insert(commitments).values({
      id: 'c1', personId: 'p1', owner: 'me', content: 'לשלוח הצעת מחיר', source: 'whatsapp_dm', status: 'accepted', taskId: 't1',
      createdAt: ago(40).toISOString(), updatedAt: at, ...extra,
    })
  }

  it('fires when the task has not been started for three weeks', async () => {
    await seed('not_started', 21)
    const [card] = await drafts('promise_task_stalled')
    expect(card).toMatchObject({ personId: 'p1', dedupeKey: 'promise_task_stalled:p1', severity: 'attention', materialKey: ['commitment:c1'] })
    expect(card.title).toContain('דנה')
  })

  it('stays quiet for a task that is under way, and for one that stalled less than three weeks ago', async () => {
    await seed('in_progress', 40)
    expect(await drafts('promise_task_stalled')).toHaveLength(0)
    await getTestDb().update(tasks).set({ status: 'not_started', updatedAt: ago(20).toISOString() }).where(eq(tasks.id, 't1'))
    expect(await drafts('promise_task_stalled')).toHaveLength(0)
  })

  it('is urgent only for the owner\'s own overdue promise in a work world', async () => {
    await getTestDb().insert(workspaces).values({ id: 'ws_job', name: 'עבודה', kind: 'employer', createdAt: NOW_ISO, updatedAt: NOW_ISO })
    await seed('not_started', 30, { dueInferred: day(-10) }, 'ws_job')
    expect((await drafts('promise_task_stalled'))[0].severity).toBe('urgent')
    await getTestDb().update(commitments).set({ owner: 'them' }).where(eq(commitments.id, 'c1'))
    expect((await drafts('promise_task_stalled'))[0].severity).toBe('attention')
  })

  it('a commitment is on exactly one card: with this kind live, the old-commitments card drops the ones that have a task', async () => {
    const db = getTestDb()
    await seed('not_started', 30)
    // While the new kind is in shadow the dashboard loses nothing.
    expect(await drafts('stale_commitment')).toHaveLength(1)
    await setDetectorMode(db, 'promise_task_stalled', 'live')
    expect(await drafts('stale_commitment')).toHaveLength(0)
    expect(await drafts('promise_task_stalled')).toHaveLength(1)
  })

  it('"טיפלתי" can close the tasks too', async () => {
    const caller = await createTestCaller()
    const db = getTestDb()
    await seed('not_started', 30)
    await setDetectorMode(db, 'promise_task_stalled', 'live')
    await reasonAndPersist(db)
    const card = (await listOpenInsights(db)).find((i) => i.kind === 'promise_task_stalled')!
    const result = await caller.harness.markActed({ id: card.id, closeTasks: true })
    expect(result).toMatchObject({ commitmentsClosed: 1, tasksClosed: 1 })
    expect((await db.select().from(tasks))[0].status).toBe('done')
    expect((await db.select().from(commitments))[0].status).toBe('done')
  })
})

describe('N2 — chased_on_two_channels', () => {
  beforeEach(async () => {
    await resetAll()
    await seedPerson()
  })

  const mail = (daysAgo: number, from = 'Dana <dana@x.com>') =>
    getTestDb().insert(personEmailThreads).values({
      id: 't1', personId: 'p1', gmailThreadId: 'me@x.com::t1', accountEmail: 'me@x.com', subject: 'חוזה', from, to: 'me@x.com',
      date: ago(daysAgo).toISOString(), snippet: 'אפשר לחתום?', messageCount: 1, lastSyncedAt: NOW_ISO, createdAt: NOW_ISO,
    })
  const whatsapp = (daysAgo: number, fromMe = false, id = 'w1') =>
    getTestDb().insert(whatsappDmMessages).values({
      id, personId: 'p1', whatsappJid: 'p1@s.whatsapp.net', waMessageId: id, fromMe, text: 'ראית את המייל?', ts: msAgo(daysAgo), createdAt: NOW_ISO,
    })

  it('fires when the person wrote by mail and then again on WhatsApp, and never quotes a message', async () => {
    await mail(6)
    await whatsapp(3)
    const [card] = await drafts('chased_on_two_channels')
    expect(card).toMatchObject({ personId: 'p1', dedupeKey: 'chased_on_two_channels:p1', severity: 'attention' })
    expect(card.title).toBe('דנה מחכה לך בשני ערוצים')
    expect(card.body).toContain('"חוזה"')
    expect(card.body).not.toContain('ראית את המייל')
    expect(card.materialKey).toEqual(['email:me@x.com::t1', 'whatsapp:p1'])
  })

  it('stays quiet on one channel, and when the owner already answered on the other', async () => {
    await mail(6)
    expect(await drafts('chased_on_two_channels')).toHaveLength(0)
    await whatsapp(3)
    await whatsapp(2.5, true, 'w2')
    expect(await drafts('chased_on_two_channels')).toHaveLength(0)
  })

  it('does not count a channel whose source is stale', async () => {
    await mail(6)
    await whatsapp(3)
    await setSources({ whatsapp: 'stale' })
    expect(await drafts('chased_on_two_channels')).toHaveLength(0)
  })

  it('is urgent when the first message is over a week old and a meeting is days away', async () => {
    const db = getTestDb()
    await mail(9)
    await whatsapp(3)
    await db.insert(meetings).values({ id: 'm_up', title: 'סטטוס', date: day(2), time: '10:00', createdAt: NOW_ISO, updatedAt: NOW_ISO })
    await db.insert(meetingPeople).values({ meetingId: 'm_up', personId: 'p1' })
    expect((await drafts('chased_on_two_channels'))[0].severity).toBe('urgent')
  })
})

describe('N3 — quote_going_stale', () => {
  beforeEach(async () => {
    await resetAll()
    await seedPerson()
  })

  const quote = (id: string, validUntilOffset: number, extra: Partial<typeof salesDocuments.$inferInsert> = {}) =>
    getTestDb().insert(salesDocuments).values({
      id, docType: 'quote', status: 'issued', issueDate: day(-20), validUntil: day(validUntilOffset), clientName: `לקוח ${id}`, total: '16520',
      createdAt: NOW_ISO, updatedAt: NOW_ISO, ...extra,
    })

  it('reports a quote about to expire, as information, and never as a debt', async () => {
    await quote('q1', 5)
    const [card] = await drafts('quote_going_stale')
    expect(card.severity).toBe('info')
    expect(card.body).toContain('פג בעוד 5 ימים')
    expect(card.body).not.toMatch(/תשלום|שולם/)
    expect(card.materialKey).toEqual(['quote:q1'])
  })

  it('raises it to attention, and names the meeting, when the client is on the calendar', async () => {
    const db = getTestDb()
    await quote('q1', 5, { personId: 'p1' })
    await db.insert(meetings).values({ id: 'm_up', title: 'סטטוס', date: day(3), time: '10:00', createdAt: NOW_ISO, updatedAt: NOW_ISO })
    await db.insert(meetingPeople).values({ meetingId: 'm_up', personId: 'p1' })
    const [card] = await drafts('quote_going_stale')
    expect(card.severity).toBe('attention')
    expect(card.body).toContain('פגישה עם דנה')
  })

  it('stays quiet for a converted quote, a quote far from its date, and one more than 30 days past it', async () => {
    await quote('q_far', 30)
    await quote('q_old', -31)
    await quote('q_conv', 3)
    await getTestDb().insert(salesDocuments).values({
      id: 'inv', docType: 'tax_invoice', status: 'issued', issueDate: day(0), relatedDocumentId: 'q_conv', clientName: 'x', total: '1', createdAt: NOW_ISO, updatedAt: NOW_ISO,
    })
    expect(await drafts('quote_going_stale')).toHaveLength(0)
  })

  it('is never urgent', async () => {
    await quote('q1', -20, { personId: 'p1' })
    expect((await drafts('quote_going_stale'))[0].severity).not.toBe('urgent')
  })
})

describe('admission: shadow, verdict, gate', () => {
  beforeEach(resetAll)

  const shadowRow = (i: number, createdDaysAgo: number, verdict: string | null = null) => ({
    id: `sh${i}`, kind: 'promise_task_stalled', title: 't', body: 'b', severity: 'attention', score: 0.5, personId: null, mode: 'shadow',
    status: 'open', dedupeKey: `promise_task_stalled:k${i}`, generatedAt: NOW_ISO, lastFiredAt: NOW_ISO,
    createdAt: ago(createdDaysAgo).toISOString(), updatedAt: NOW_ISO, shadowVerdict: verdict,
  })

  it('names what a shadow kind is still missing', () => {
    expect(promotionBlock({ shadowDays: 3, judged: 9, usefulShare: 1 })).toContain('3 ימים')
    expect(promotionBlock({ shadowDays: 20, judged: 2, usefulShare: 1 })).toContain('2 כרטיסים')
    expect(promotionBlock({ shadowDays: 20, judged: 5, usefulShare: 0.4 })).toContain('40%')
    expect(promotionBlock({ shadowDays: 14, judged: 5, usefulShare: 0.6 })).toBeNull()
  })

  it('new kinds start in shadow and are not on the dashboard', async () => {
    const stats = await detectorStats(getTestDb())
    for (const kind of ['promise_task_stalled', 'chased_on_two_channels', 'quote_going_stale']) {
      expect(stats.find((s) => s.kind === kind)).toMatchObject({ mode: 'shadow', promotable: false })
    }
  })

  it('only a shadow card can be judged, and the verdict outlives the card', async () => {
    const db = getTestDb()
    await db.insert(harnessInsights).values([shadowRow(1, 20), { ...shadowRow(2, 20), mode: 'live', kind: 'stale_commitment', dedupeKey: 'live1' }])
    expect(await judgeShadowInsight(db, 'sh1', 'useful')).toBe('ok')
    expect(await judgeShadowInsight(db, 'sh2', 'useful')).toBe('not_shadow')
    expect(await judgeShadowInsight(db, 'nope', 'useful')).toBe('not_found')
    await db.update(harnessInsights).set({ status: 'retired' }).where(eq(harnessInsights.id, 'sh1'))
    expect((await detectorStats(db)).find((s) => s.kind === 'promise_task_stalled')).toMatchObject({ judged: 1, usefulShare: 1 })
  })

  it('refuses to go live without the evidence, allows it with the evidence, and allows an explicit override', async () => {
    const db = getTestDb()
    await db.insert(harnessInsights).values([1, 2, 3].map((i) => shadowRow(i, 20, 'useful')))
    const refused = await changeDetectorMode(db, { kind: 'promise_task_stalled', mode: 'live' })
    expect(refused).toMatchObject({ ok: false, reason: 'gate' })
    expect((await detectorStats(db)).find((s) => s.kind === 'promise_task_stalled')?.mode).toBe('shadow')

    expect(await changeDetectorMode(db, { kind: 'promise_task_stalled', mode: 'live', override: true })).toEqual({ ok: true })
    await setDetectorMode(db, 'promise_task_stalled', 'shadow')

    await db.insert(harnessInsights).values([4, 5].map((i) => shadowRow(i, 20, 'useful')))
    expect(await changeDetectorMode(db, { kind: 'promise_task_stalled', mode: 'live' })).toEqual({ ok: true })
  })

  it('a kind that is live by default can come back from shadow without the gate', async () => {
    const db = getTestDb()
    await setDetectorMode(db, 'stale_commitment', 'shadow')
    expect(await changeDetectorMode(db, { kind: 'stale_commitment', mode: 'live' })).toEqual({ ok: true })
  })

  it('one in, one out: over the limit, going live needs a kind to move to shadow', async () => {
    const db = getTestDb()
    await db.insert(harnessInsights).values([1, 2, 3, 4, 5].map((i) => shadowRow(i, 20, 'useful')))
    await db.insert(harnessRuns).values([1, 2, 3].map((d) => ({
      id: `r${d}`, trigger: 'cron_hourly', lock: 'reason', status: 'ok', startedAt: ago(d).toISOString(), finishedAt: ago(d).toISOString(), visible: 15,
    })))
    expect(await visibleMedian(db)).toBe(15)
    expect(await changeDetectorMode(db, { kind: 'promise_task_stalled', mode: 'live' })).toMatchObject({ ok: false, reason: 'over_limit', median: 15 })
    expect(await changeDetectorMode(db, { kind: 'promise_task_stalled', mode: 'live', demoteKind: 'calendar_overload' })).toEqual({ ok: true })
    const stats = await detectorStats(db)
    expect(stats.find((s) => s.kind === 'promise_task_stalled')?.mode).toBe('live')
    expect(stats.find((s) => s.kind === 'calendar_overload')?.mode).toBe('shadow')
  })

  it('records how many cards the dashboard shows after each run, and takes the last run of each day', async () => {
    const db = getTestDb()
    await seedPerson()
    await db.insert(commitments).values({
      id: 'c1', personId: 'p1', owner: 'me', content: 'x', source: 'whatsapp_dm', status: 'accepted', createdAt: ago(40).toISOString(), updatedAt: NOW_ISO,
    })
    await reasonAndPersist(db)
    const [run] = await db.select().from(harnessRuns)
    expect(run.visible).toBe(1)
    expect(await visibleMedian(db)).toBe(1)
  })
})
