/**
 * Spec: docs/specs/harness-hardening.md, phase 1.
 * Real cases the harness got wrong in production, and the guarantees that replace them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import {
  commitments,
  financeTransactions,
  harnessInsights,
  harnessRuns,
  meetings,
  meetingPeople,
  people,
  personEmailThreads,
  salesDocumentPayments,
  salesDocuments,
  slackChannels,
  slackMembers,
  slackMessages,
  userSettings,
  vatEntries,
  whatsappDmMessages,
} from '@ak-system/database'
import { createTestCaller, getTestDb, resetDb } from '../test-utils'
import { addMute, detectorStats, listMutes, repointMutes } from './harness-feedback'
import {
  dismissInsight,
  listOpenInsights,
  markInsightActed,
  persistInsights,
  phraseInsights,
  reasonAndPersist,
  runDetectors,
  runDetectorsDetailed,
  snoozeInsight,
  type HarnessInsightDraft,
} from './harness-reasoner'
import { addPendingIndexScopes, beginRun, degradedDetectors, drainPendingIndexScopes, finishRun, harnessRunState, listRuns } from './harness-runs'
import { indexHarnessWorldLocked } from './harness-index-run'
import { harnessPushGate, harnessPushesToday, inQuietHours, recordPushOutcome } from './harness-push-policy'
import { indexHarnessWorld, personSignals } from './harness-context'
import { loadAttention } from './relationship-attention'
import * as worldScope from './world-scope'

const NOW_ISO = new Date().toISOString()
const day = (daysFromNow: number) => new Date(Date.now() + daysFromNow * 86_400_000).toISOString().slice(0, 10)
const ts = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString()
// Pinned outside a VAT filing month so the VAT reminder does not join every run.
const QUIET_NOW = new Date('2026-10-12T09:00:00.000Z')

async function resetAll() {
  await resetDb()
  const db = getTestDb()
  await db.delete(salesDocumentPayments)
  await db.delete(salesDocuments)
  await db.delete(financeTransactions)
  await db.delete(vatEntries)
}

async function seedPerson(id = 'p1', name = 'דנה') {
  await getTestDb().insert(people).values({ id, name, status: 'confirmed', source: 'manual', createdAt: NOW_ISO })
}

async function seedDoc(id: string, docType: string, extra: Partial<typeof salesDocuments.$inferInsert> = {}) {
  await getTestDb().insert(salesDocuments).values({
    id, docType, status: 'issued', issueDate: day(-40), clientName: `לקוח ${id}`, total: '1000',
    createdAt: NOW_ISO, updatedAt: NOW_ISO, ...extra,
  })
}

async function seedPayment(id: string, documentId: string, amount: string) {
  await getTestDb().insert(salesDocumentPayments).values({ id, documentId, amount, paidDate: day(-5), createdAt: NOW_ISO })
}

const invoiceCard = async () => (await runDetectors(getTestDb())).find((i) => i.kind === 'unpaid_invoice')

describe('unpaid_invoice — only tax invoices, paid means receipted', () => {
  beforeEach(resetAll)

  it('does not report issued quotes (the two "unpaid invoices" in production were quotes)', async () => {
    await seedDoc('q1', 'quote', { total: '16520' })
    await seedDoc('q2', 'quote', { total: '1180' })
    await seedDoc('pf1', 'proforma')
    await seedDoc('tir1', 'tax_invoice_receipt')
    expect(await invoiceCard()).toBeUndefined()
  })

  it('does not report an invoice whose receipt covers it', async () => {
    await seedDoc('inv1', 'tax_invoice')
    await seedDoc('rc1', 'receipt', { relatedDocumentId: 'inv1' })
    await seedPayment('pay1', 'rc1', '1000')
    expect(await invoiceCard()).toBeUndefined()
  })

  it('does not report a credited invoice', async () => {
    await seedDoc('inv1', 'tax_invoice', { creditedByDocumentId: 'cr1' })
    await seedDoc('cr1', 'credit_invoice')
    expect(await invoiceCard()).toBeUndefined()
  })

  it('reports the open amount when a receipt covers only part', async () => {
    await seedDoc('inv1', 'tax_invoice', { dueDate: day(-20) })
    await seedDoc('rc1', 'receipt', { relatedDocumentId: 'inv1', total: '400' })
    await seedPayment('pay1', 'rc1', '400')
    const card = await invoiceCard()
    expect(card?.title).toContain('ממתין לתשלום')
    expect(card?.body).toContain('600')
    expect(card?.materialKey).toEqual(['invoice:inv1'])
  })

  it('still reports an invoice with a payment recorded on it and no receipt, and says the receipt is missing', async () => {
    await seedDoc('inv1', 'tax_invoice', { dueDate: day(-20) })
    await seedPayment('pay1', 'inv1', '1000')
    const card = await invoiceCard()
    expect(card?.body).toContain('נרשם תשלום — חסרה קבלה')
  })

  it('a draft receipt does not count as payment', async () => {
    await seedDoc('inv1', 'tax_invoice')
    await seedDoc('rc1', 'receipt', { relatedDocumentId: 'inv1', status: 'draft' })
    await seedPayment('pay1', 'rc1', '1000')
    expect(await invoiceCard()).toBeDefined()
  })

  it('is informational inside the payment terms and urgent well past them', async () => {
    await seedDoc('inv1', 'tax_invoice', { issueDate: day(-3), dueDate: day(20) })
    expect((await invoiceCard())?.severity).toBe('info')
    await getTestDb().update(salesDocuments).set({ dueDate: day(-20) }).where(eq(salesDocuments.id, 'inv1'))
    expect((await invoiceCard())?.severity).toBe('urgent')
  })
})

async function seedThread(id: string, extra: Partial<typeof personEmailThreads.$inferInsert> = {}) {
  await getTestDb().insert(personEmailThreads).values({
    id,
    personId: 'p1',
    gmailThreadId: `me@x.com::${id}`,
    accountEmail: 'me@x.com',
    subject: 'תקציב',
    from: 'Dana <dana@x.com>',
    to: 'me@x.com',
    date: ts(5),
    snippet: 'אפשר לשלוח את הקובץ?',
    messageCount: 1,
    lastSyncedAt: NOW_ISO,
    createdAt: NOW_ISO,
    ...extra,
  })
}

const backlogCard = async () => (await runDetectors(getTestDb())).find((i) => i.kind === 'reply_backlog')

describe('reply_backlog — conversations, not rows', () => {
  beforeEach(async () => {
    await resetAll()
    await seedPerson('p1', 'דנה')
    await seedPerson('p2', 'יוסי')
    await seedPerson('p3', 'מיכל')
  })

  it('counts one thread once however many people are on it', async () => {
    // One thread stored once per person on it — production counted 441 rows that were 71 threads.
    for (const personId of ['p1', 'p2', 'p3']) {
      await seedThread(`shared_${personId}`, { personId, gmailThreadId: 'me@x.com::shared' })
    }
    expect(await backlogCard()).toBeUndefined() // one conversation is below the minimum of three
    await seedThread('t2')
    await seedThread('t3')
    const card = await backlogCard()
    expect(card?.title).toBe('3 שיחות מחכות לתשובה')
    expect(card?.materialKey).toHaveLength(3)
  })

  it('does not count mail the owner wrote last', async () => {
    await seedThread('t1')
    await seedThread('t2')
    await seedThread('t3', { from: 'Me <me@x.com>', to: 'dana@x.com' })
    expect(await backlogCard()).toBeUndefined()
  })

  it('does not count a broadcast, even one that asks a question', async () => {
    await seedThread('t1')
    await seedThread('t2')
    await seedThread('t3', { recipientCount: 12, to: 'team@x.com, me@x.com' })
    expect(await backlogCard()).toBeUndefined()
    const [row] = await getTestDb().select().from(personEmailThreads).where(eq(personEmailThreads.id, 't3'))
    expect(row.replyNeed).toBe('fyi')
  })

  it('relabels a calendar acceptance that an older run stored as needing a reply', async () => {
    await seedThread('t1')
    await seedThread('t2')
    await seedThread('t3', { subject: 'Accepted: סטטוס שבועי', snippet: 'Dana accepted', replyNeed: 'needs_reply' })
    expect(await backlogCard()).toBeUndefined()
    const [row] = await getTestDb().select().from(personEmailThreads).where(eq(personEmailThreads.id, 't3'))
    expect(row.replyNeed).toBe('fyi')
  })

  it('ignores mail older than three weeks and younger than two days', async () => {
    await seedThread('t1')
    await seedThread('t2')
    await seedThread('old', { date: ts(40) })
    await seedThread('fresh', { date: ts(0.5) })
    expect(await backlogCard()).toBeUndefined()
  })

  it('counts WhatsApp only when they wrote last, two to fourteen days ago', async () => {
    const db = getTestDb()
    const dm = (id: string, personId: string, fromMe: boolean, daysAgo: number) => ({
      id, personId, whatsappJid: `${personId}@s.whatsapp.net`, waMessageId: id, fromMe, text: 'היי',
      ts: Date.now() - daysAgo * 86_400_000, createdAt: NOW_ISO,
    })
    await db.insert(whatsappDmMessages).values([
      dm('w1', 'p1', false, 3),
      dm('w2', 'p2', false, 30), // too old to be a reply owed
      dm('w3', 'p3', false, 5),
      dm('w4', 'p3', true, 4), // the owner answered
    ])
    await seedThread('t1')
    await seedThread('t2')
    const card = await backlogCard()
    expect(card?.materialKey).toContain('whatsapp:p1')
    expect(card?.materialKey).not.toContain('whatsapp:p2')
    expect(card?.materialKey).not.toContain('whatsapp:p3')
    expect(card?.title).toBe('3 שיחות מחכות לתשובה')
  })

  it('counts a Slack DM only when the owner is known, and never a channel', async () => {
    const db = getTestDb()
    await db.insert(slackChannels).values([
      { id: 'sc1', teamId: 'T1', channelId: 'D1', name: 'dm-dana', kind: 'dm', memberNames: JSON.stringify(['Dana']), updatedAt: NOW_ISO },
      { id: 'sc2', teamId: 'T1', channelId: 'C1', name: 'general', kind: 'channel', updatedAt: NOW_ISO },
    ])
    const msg = (id: string, channelId: string, userId: string, daysAgo: number) => ({
      id, teamId: 'T1', channelId, slackTs: id, userId, userName: userId, text: 'hey',
      ts: Date.now() - daysAgo * 86_400_000, createdAt: NOW_ISO,
    })
    await db.insert(slackMessages).values([msg('s1', 'D1', 'U_DANA', 3), msg('s2', 'C1', 'U_OTHER', 3)])
    await seedThread('t1')
    await seedThread('t2')

    // Without an owner member the harness cannot tell who spoke last: the Slack part is not configured.
    const blind = await runDetectorsDetailed(db)
    expect(blind.drafts.find((d) => d.kind === 'reply_backlog')).toBeUndefined()
    expect(blind.records.find((r) => r.name === 'reply_backlog')?.note).toContain('not_configured')

    await db.insert(slackMembers).values({ userId: 'U_ME', teamId: 'T1', isSelf: true, updatedAt: NOW_ISO })
    const card = await backlogCard()
    expect(card?.materialKey).toContain('slack:D1')
    expect(card?.materialKey).not.toContain('slack:C1')
  })
})

describe('a detector that could not answer does not clear anything', () => {
  beforeEach(resetAll)
  afterEach(() => vi.restoreAllMocks())

  const conflictCard: HarnessInsightDraft = {
    kind: 'project_world_conflict', title: 'קישורים בין עולמות', body: 'ב', severity: 'attention', score: 0.45,
    personId: null, sources: [], materialKey: ['meeting:m1'], dedupeKey: 'project_world_conflict:a:b', ttlDays: 7,
  }

  it('keeps the card open through failing runs, and records the failure', async () => {
    const db = getTestDb()
    await persistInsights(db, [conflictCard], QUIET_NOW)
    vi.spyOn(worldScope, 'listWorldConflicts').mockRejectedValue(new Error('db is locked'))

    for (let hour = 1; hour <= 3; hour++) {
      const result = await reasonAndPersist(db, new Date(QUIET_NOW.getTime() + hour * 3600000))
      expect(result.status).toBe('partial')
    }
    const [row] = await db.select().from(harnessInsights)
    expect(row.status).toBe('open')
    expect(row.clearStreak).toBe(0)

    const [run] = await listRuns(db, { lock: 'reason', limit: 1 })
    const record = run.detectors.find((d) => d.name === 'project_world_conflict')
    expect(record).toMatchObject({ status: 'error', error: 'db is locked' })
  })

  it('retires the same card once the detector answers "clear" twice', async () => {
    const db = getTestDb()
    await persistInsights(db, [conflictCard], QUIET_NOW)
    await reasonAndPersist(db, new Date(QUIET_NOW.getTime() + 3600000))
    await reasonAndPersist(db, new Date(QUIET_NOW.getTime() + 7200000))
    const [row] = await db.select().from(harnessInsights)
    expect(row.status).toBe('retired')
  })
})

describe('owner actions and the way back', () => {
  beforeEach(resetAll)

  const pile = (ids: string[]): HarnessInsightDraft => ({
    kind: 'commitment_due_no_task', title: `${ids.length} התחייבויות`, body: 'ב', severity: 'attention', score: 0.6, personId: null,
    sources: ids.slice(0, 3).map((id) => ({ nodeId: `commitment:${id}`, kind: 'commitment', label: id })),
    materialKey: ids.map((id) => `commitment:${id}`), dedupeKey: 'commitment_due_no_task', ttlDays: 7,
  })
  const at = (days: number) => new Date(QUIET_NOW.getTime() + days * 86_400_000)

  it('a dismissed card stays closed on the same facts, and returns with what is new after the cooldown', async () => {
    const db = getTestDb()
    await persistInsights(db, [pile(['a', 'b'])], at(0))
    const [row] = await db.select().from(harnessInsights)
    expect(await dismissInsight(db, row.id, 'not_relevant', at(0))).toBe('ok')

    // Same items a month later: the owner already decided about these.
    await persistInsights(db, [pile(['a', 'b'])], at(30))
    expect(await listOpenInsights(db, { now: at(30) })).toHaveLength(0)

    // A new item inside the cooldown: still closed.
    await persistInsights(db, [pile(['a', 'b', 'c'])], at(5))
    expect(await listOpenInsights(db, { now: at(5) })).toHaveLength(0)

    // A new item after the cooldown: back, as a new episode that names what is new.
    await persistInsights(db, [pile(['a', 'b', 'c'])], at(31))
    const [open] = await listOpenInsights(db, { now: at(31) })
    expect(open).toMatchObject({ reopened: true, episode: 2, newItemIds: ['commitment:c'], notifiedAt: null })
  })

  it('rejects an action on a card that is not open', async () => {
    const db = getTestDb()
    await persistInsights(db, [pile(['a'])], at(0))
    const [row] = await db.select().from(harnessInsights)
    expect(await markInsightActed(db, row.id, at(0))).toBe('ok')
    expect(await markInsightActed(db, row.id, at(0))).toBe('not_open')
    expect(await dismissInsight(db, row.id, 'wrong', at(0))).toBe('not_open')
    expect(await snoozeInsight(db, row.id, 3, at(0))).toBe('not_open')
    expect(await markInsightActed(db, 'missing', at(0))).toBe('not_found')
  })

  it('a snoozed card is hidden, then wakes on its own without a new notification', async () => {
    const db = getTestDb()
    await persistInsights(db, [pile(['a'])], at(0))
    const [row] = await db.select().from(harnessInsights)
    await db.update(harnessInsights).set({ notifiedAt: at(0).toISOString() }).where(eq(harnessInsights.id, row.id))
    expect(await snoozeInsight(db, row.id, 3, at(0))).toBe('ok')

    await persistInsights(db, [pile(['a'])], at(1))
    expect(await listOpenInsights(db, { now: at(1) })).toHaveLength(0)

    await persistInsights(db, [pile(['a'])], at(4))
    const [open] = await listOpenInsights(db, { now: at(4) })
    expect(open.id).toBe(row.id)
    expect(open.notifiedAt).toBe(at(0).toISOString())
  })

  it('a snooze cannot outlive a card with a real deadline', async () => {
    const db = getTestDb()
    await persistInsights(db, [{
      kind: 'vat_filing_window', title: 'מע״מ', body: 'ב', severity: 'attention', score: 0.55, personId: null,
      sources: [], dedupeKey: 'vat_filing_window:2026:5', ttlDays: 2,
    }], at(0))
    const [row] = await db.select().from(harnessInsights)
    await snoozeInsight(db, row.id, 7, at(0))
    const [after] = await db.select().from(harnessInsights)
    expect(after.snoozedUntil).toBe(row.expiresAt)
  })
})

describe('what is stored and what is shown', () => {
  beforeEach(async () => {
    await resetAll()
    await seedPerson()
  })

  const card = (kind: string, score: number, severity: 'attention' | 'urgent' = 'attention'): HarnessInsightDraft => ({
    kind, title: kind, body: 'ב', severity, score, personId: 'p1',
    sources: [{ nodeId: 'person:p1', kind: 'person', label: 'דנה' }, { nodeId: `commitment:${kind}`, kind: 'commitment', label: kind }],
    dedupeKey: `${kind}:p1`, ttlDays: 7,
  })

  it('shows one card per person but keeps the other stored and open', async () => {
    const db = getTestDb()
    await persistInsights(db, [card('cooling_with_open_loop', 0.9), card('stale_commitment', 0.5)])
    expect((await listOpenInsights(db)).map((i) => i.kind)).toEqual(['cooling_with_open_loop'])
    expect((await db.select().from(harnessInsights)).every((r) => r.status === 'open')).toBe(true)

    // When the winner is closed, the other card takes its place — it was never retired.
    const [winner] = await listOpenInsights(db)
    await markInsightActed(db, winner.id)
    expect((await listOpenInsights(db)).map((i) => i.kind)).toEqual(['stale_commitment'])
  })

  it('ranks by severity before score', async () => {
    const db = getTestDb()
    await persistInsights(db, [
      { ...card('stale_commitment', 0.95), personId: null, dedupeKey: 'k_attention' },
      { ...card('commitment_due_no_task', 0.3, 'urgent'), personId: null, dedupeKey: 'k_urgent' },
    ])
    expect((await listOpenInsights(db)).map((i) => i.severity)).toEqual(['urgent', 'attention'])
  })

  it('never shows a shadow kind, and a person page still gets every live card about the person', async () => {
    const db = getTestDb()
    await persistInsights(db, [card('silent_before_meeting', 0.99, 'urgent'), card('cooling_with_open_loop', 0.9), card('stale_commitment', 0.5)])
    const [shadow] = await db.select().from(harnessInsights).where(eq(harnessInsights.kind, 'silent_before_meeting'))
    expect(shadow.mode).toBe('shadow')
    expect((await listOpenInsights(db)).map((i) => i.kind)).toEqual(['cooling_with_open_loop'])
    expect((await listOpenInsights(db, { personId: 'p1' })).map((i) => i.kind)).toEqual(['cooling_with_open_loop', 'stale_commitment'])
  })
})

describe('phrasing guard', () => {
  const drafts: HarnessInsightDraft[] = [
    { kind: 'stale_commitment', title: 'התחייבות פתוחה 25 ימים · דנה', body: 'אתה הבטחת: הצעת מחיר', severity: 'attention', score: 0.5, personId: null, sources: [], dedupeKey: 'k1', ttlDays: 7 },
    { kind: 'unpaid_invoice', title: 'ממתין לתשלום: 2 חשבוניות מס', body: 'לקוח: 600 ₪', severity: 'attention', score: 0.9, personId: null, sources: [], dedupeKey: 'k2', ttlDays: 7 },
  ]
  const phraser = (title: string) => async () =>
    JSON.stringify({ insights: [{ dedupeKey: 'k1', title, body: 'כדאי לסגור השבוע', score: 1 }, { dedupeKey: 'k2', title: 'נוסח אחר', body: 'x' }] })

  it('keeps the model wording when every number in it was stated by the detector', async () => {
    const { insights } = await phraseInsights(drafts, phraser('דנה מחכה כבר 25 ימים'))
    expect(insights[0].title).toBe('דנה מחכה כבר 25 ימים')
  })

  it('throws away a rewrite that introduces a number', async () => {
    const { insights } = await phraseInsights(drafts, phraser('דנה מחכה כבר 30 ימים'))
    expect(insights[0].title).toBe(drafts[0].title)
  })

  it('never rewords a kind that is not marked for phrasing, and never takes a score from the model', async () => {
    const { insights } = await phraseInsights(drafts, phraser('דנה מחכה כבר 25 ימים'))
    expect(insights[1].title).toBe(drafts[1].title)
    expect(insights[0].score).toBe(0.5)
  })
})

describe('run ledger and locks', () => {
  beforeEach(resetAll)

  it('records every reasoner run with one entry per detector', async () => {
    const db = getTestDb()
    const result = await reasonAndPersist(db, QUIET_NOW, { trigger: 'cron_hourly' })
    expect(result.status).toBe('ok')
    const [run] = await listRuns(db, { lock: 'reason' })
    expect(run).toMatchObject({ trigger: 'cron_hourly', status: 'ok', id: result.runId })
    expect(run.finishedAt).toBeTruthy()
    expect(run.detectors.map((d) => d.name)).toEqual(expect.arrayContaining(['unpaid_invoice', 'reply_backlog', 'behavioral', 'weekly_narrative']))
    expect(run.detectors.every((d) => d.status === 'ok')).toBe(true)
  })

  it('a second reasoner run steps aside while the first holds the lock, and says so', async () => {
    const db = getTestDb()
    const held = await beginRun(db, { trigger: 'cron_full', lock: 'reason', now: QUIET_NOW })
    expect(held).toBeTruthy()
    const second = await reasonAndPersist(db, new Date(QUIET_NOW.getTime() + 60_000))
    expect(second).toMatchObject({ status: 'skipped_locked', runId: null })
    const statuses = (await listRuns(db, { lock: 'reason' })).map((r) => r.status).sort()
    expect(statuses).toEqual(['running', 'skipped_locked'])
  })

  it('takes over a lock whose run never finished', async () => {
    const db = getTestDb()
    await beginRun(db, { trigger: 'cron_full', lock: 'reason', now: new Date(QUIET_NOW.getTime() - 3 * 3600000) })
    const result = await reasonAndPersist(db, QUIET_NOW)
    expect(result.status).toBe('ok')
    const dead = (await listRuns(db, { lock: 'reason' })).find((r) => r.status === 'failed')
    expect(dead?.error).toContain('abandoned')
  })

  it('the index and reason locks are independent', async () => {
    const db = getTestDb()
    await beginRun(db, { trigger: 'manual', lock: 'index', now: QUIET_NOW })
    expect((await reasonAndPersist(db, QUIET_NOW)).status).toBe('ok')
  })

  it('an index request that finds the lock held leaves its scopes for the holder, which drains them', async () => {
    const db = getTestDb()
    await seedPerson()
    const holder = await beginRun(db, { trigger: 'cron_full', lock: 'index' })
    const deferred = await indexHarnessWorldLocked(db, { scopes: ['people'] })
    expect(deferred).toMatchObject({ deferred: true, nodes: 0 })
    await addPendingIndexScopes(db, ['email', 'people'])
    expect((await drainPendingIndexScopes(db)).sort()).toEqual(['email', 'people'])
    expect(await drainPendingIndexScopes(db)).toEqual([])

    // The holder finishes; the next index run picks up scopes that arrived meanwhile.
    await finishRun(db, holder as string, { status: 'ok' })
    await addPendingIndexScopes(db, ['people'])
    const run = await indexHarnessWorldLocked(db, { scopes: ['meetings'] })
    expect(run.deferred).toBe(false)
    expect(run.byScope.people).toBeGreaterThan(0)
    expect(await drainPendingIndexScopes(db)).toEqual([])
  })

  it('reads the harness state from the ledger: clear, active, stale, degraded', async () => {
    const db = getTestDb()
    expect((await harnessRunState(db, 0, QUIET_NOW)).state).toBe('never_ran')
    await reasonAndPersist(db, QUIET_NOW)
    expect((await harnessRunState(db, 0, new Date(QUIET_NOW.getTime() + 60_000))).state).toBe('clear')
    expect((await harnessRunState(db, 2, new Date(QUIET_NOW.getTime() + 60_000))).state).toBe('active')
    expect((await harnessRunState(db, 0, new Date(QUIET_NOW.getTime() + 9 * 3600000))).state).toBe('stale')
  })

  it('calls the harness degraded when one detector fails three runs in a row', () => {
    const run = (hoursAgo: number, status: 'ok' | 'error') => ({
      startedAt: new Date(QUIET_NOW.getTime() - hoursAgo * 3600000).toISOString(),
      detectors: [{ name: 'reply_backlog', status, ms: 1, raw: 0 }, { name: 'unpaid_invoice', status: 'ok' as const, ms: 1, raw: 0 }],
    })
    expect(degradedDetectors([run(0, 'error'), run(1, 'error')], QUIET_NOW)).toEqual([])
    expect(degradedDetectors([run(0, 'error'), run(1, 'error'), run(2, 'error')], QUIET_NOW)).toEqual(['reply_backlog'])
    expect(degradedDetectors([run(0, 'ok'), run(1, 'error'), run(2, 'error'), run(3, 'error')], QUIET_NOW)).toEqual([])
    expect(degradedDetectors([run(0, 'error'), run(7, 'error')], QUIET_NOW)).toEqual(['reply_backlog'])
  })
})

describe('migration of rows written before the lifecycle', () => {
  beforeEach(async () => {
    await resetAll()
    await getTestDb().update(userSettings).set({ harnessLifecycleMigratedAt: null }).where(eq(userSettings.id, 'default'))
  })

  it('opens what should be open without sending a single push, exactly once', async () => {
    const db = getTestDb()
    await seedPerson()
    await db.insert(commitments).values({
      id: 'c_old', personId: 'p1', owner: 'me', content: 'לשלוח הצעת מחיר', source: 'whatsapp_dm', status: 'accepted',
      createdAt: new Date(QUIET_NOW.getTime() - 40 * 86_400_000).toISOString(), updatedAt: NOW_ISO,
    })
    const old = (id: string, status: string, key: string, kind: string) => ({
      id, kind, title: 'ישן', body: 'ב', severity: 'attention', score: 0.5, personId: null,
      sources: JSON.stringify([{ nodeId: 'commitment:c_old', kind: 'commitment', label: 'x' }]),
      status, dedupeKey: key, generatedAt: ts(3), createdAt: ts(60), updatedAt: ts(3),
    })
    await db.insert(harnessInsights).values([
      // Retired by the old one-card-per-person cut while its condition still holds.
      old('h_retired', 'retired', 'stale_commitment:c_old', 'stale_commitment'),
      old('h_dismissed', 'dismissed', 'proposed_commitment_pile', 'proposed_commitment_pile'),
    ])

    await reasonAndPersist(db, QUIET_NOW)
    // The commitment's card is now keyed by the person; the old per-commitment row stays retired.
    const [card] = await db.select().from(harnessInsights).where(eq(harnessInsights.dedupeKey, 'stale_commitment:p1'))
    expect(card.status).toBe('open')
    expect(card.notifiedAt).toBe(QUIET_NOW.toISOString()) // already "notified": the migration pushes nothing
    const [oldRow] = await db.select().from(harnessInsights).where(eq(harnessInsights.id, 'h_retired'))
    expect(oldRow.status).toBe('retired')

    const [dismissed] = await db.select().from(harnessInsights).where(eq(harnessInsights.id, 'h_dismissed'))
    expect(dismissed).toMatchObject({ status: 'dismissed', closedBy: 'owner', closedReason: 'not_relevant', closedMaterialKey: null })
    expect(dismissed.firstSeenAt).toBe(dismissed.createdAt)

    const [settings] = await db.select().from(userSettings).where(eq(userSettings.id, 'default'))
    expect(settings.harnessLifecycleMigratedAt).toBeTruthy()
  })
})

describe('push policy', () => {
  beforeEach(resetAll)
  const settings = { quietStart: '22:00', quietEnd: '07:00', dailyMax: 3 }
  // 2026-11-30 is winter time in Israel: local = UTC + 2.
  const local = (hhmm: string) => new Date(`2026-11-30T${hhmm}:00+02:00`)

  it('knows quiet hours that cross midnight', () => {
    expect(inQuietHours(local('02:25'), settings)).toBe(true)
    expect(inQuietHours(local('22:00'), settings)).toBe(true)
    expect(inQuietHours(local('06:59'), settings)).toBe(true)
    expect(inQuietHours(local('07:00'), settings)).toBe(false)
    expect(inQuietHours(local('21:59'), settings)).toBe(false)
    expect(inQuietHours(local('03:00'), { quietStart: '00:00', quietEnd: '00:00' })).toBe(false)
  })

  it('holds a push in quiet hours and when the daily ceiling is reached', () => {
    expect(harnessPushGate(local('02:25'), settings, 0)).toBe('quiet_hours')
    expect(harnessPushGate(local('10:00'), settings, 3)).toBe('daily_budget')
    expect(harnessPushGate(local('10:00'), settings, 2)).toBe('send')
  })

  const seedCards = async (ids: string[]) => {
    await persistInsights(getTestDb(), ids.map((id) => ({
      kind: 'commitment_due_no_task', title: id, body: 'ב', severity: 'urgent' as const, score: 0.8, personId: null,
      sources: [], dedupeKey: id, ttlDays: 7,
    })))
    return (await getTestDb().select().from(harnessInsights)).map((r) => r.id)
  }

  it('stamps a card only when something was delivered, and gives up after three failures', async () => {
    const db = getTestDb()
    const ids = await seedCards(['k1'])
    expect(await recordPushOutcome(db, ids, false)).toEqual({ gaveUp: [] })
    expect(await recordPushOutcome(db, ids, false)).toEqual({ gaveUp: [] })
    let [row] = await db.select().from(harnessInsights)
    expect(row).toMatchObject({ notifiedAt: null, pushAttempts: 2 })

    expect(await recordPushOutcome(db, ids, false)).toEqual({ gaveUp: ids })
    ;[row] = await db.select().from(harnessInsights)
    expect(row.notifiedAt).toBeTruthy()
  })

  it('counts one push per delivery, on the local day', async () => {
    const db = getTestDb()
    const ids = await seedCards(['k1', 'k2', 'k3'])
    const morning = local('09:00')
    await recordPushOutcome(db, ids.slice(0, 2), true, morning) // one push carrying two cards
    await recordPushOutcome(db, ids.slice(2), true, local('12:00'))
    expect(await harnessPushesToday(db, local('13:00'))).toBe(2)
    // 23:30 local on the 30th is still the 30th, although it is the same UTC day as an early-morning push.
    expect(await harnessPushesToday(db, new Date('2026-12-01T10:00:00+02:00'))).toBe(0)
  })
})

describe('one clock', () => {
  beforeEach(async () => {
    await resetAll()
    await seedPerson()
  })

  it('counts a late-evening WhatsApp message on the local day it was sent', async () => {
    const db = getTestDb()
    await db.insert(whatsappDmMessages).values({
      id: 'w1', personId: 'p1', whatsappJid: 'p1@s.whatsapp.net', waMessageId: 'w1', fromMe: false, text: 'היי',
      ts: new Date('2026-11-30T23:30:00Z').getTime(), createdAt: NOW_ISO,
    })
    const attention = await loadAttention(db, { personIds: ['p1'], now: new Date('2026-12-01T08:00:00Z') })
    expect(attention.get('p1')?.lastContact).toMatchObject({ date: '2026-12-01', channel: 'whatsapp' })
  })

  it('reasons about the local day late at night: a meeting "tomorrow" in UTC is today', async () => {
    const db = getTestDb()
    await db.insert(meetings).values([
      { id: 'm_a', title: 'א', date: '2026-12-01', time: '10:00', endTime: '11:00', createdAt: NOW_ISO, updatedAt: NOW_ISO },
      { id: 'm_b', title: 'ב', date: '2026-12-01', time: '10:30', endTime: '11:30', createdAt: NOW_ISO, updatedAt: NOW_ISO },
    ])
    await db.insert(meetingPeople).values([{ meetingId: 'm_a', personId: 'p1' }, { meetingId: 'm_b', personId: 'p1' }])
    // 22:30Z on 30 November is 00:30 on 1 December in Israel.
    const drafts = await runDetectors(db, new Date('2026-11-30T22:30:00Z'))
    const overlap = drafts.find((d) => d.kind === 'calendar_overload')
    expect(overlap?.dedupeKey).toBe('calendar_overload:2026-12-01')
    expect(overlap?.ttlDays).toBe(1)
  })
})

describe('personSignals serves live rows only', () => {
  beforeEach(async () => {
    await resetAll()
    await seedPerson()
  })

  it('drops a commitment the owner dismissed and a meeting that was deleted, though their nodes remain', async () => {
    const db = getTestDb()
    await db.insert(meetings).values({ id: 'm1', title: 'סטטוס', date: day(1), time: '10:00', createdAt: NOW_ISO, updatedAt: NOW_ISO })
    await db.insert(meetingPeople).values({ meetingId: 'm1', personId: 'p1' })
    await db.insert(commitments).values([
      { id: 'c_live', personId: 'p1', owner: 'me', content: 'חי', source: 'whatsapp_dm', status: 'accepted', createdAt: NOW_ISO, updatedAt: NOW_ISO },
      { id: 'c_gone', personId: 'p1', owner: 'me', content: 'נדחה', source: 'whatsapp_dm', status: 'accepted', createdAt: NOW_ISO, updatedAt: NOW_ISO },
    ])
    await indexHarnessWorld(db)
    await db.update(commitments).set({ status: 'dismissed' }).where(eq(commitments.id, 'c_gone'))
    await db.delete(meetingPeople)
    await db.delete(meetings)

    const signals = await personSignals(db, 'p1')
    expect(signals?.commitments.map((c) => c.id)).toEqual(['commitment:c_live'])
    expect(signals?.meetings).toEqual([])
  })
})

describe('the per-person stale card and old per-commitment dismissals', () => {
  beforeEach(async () => {
    await resetAll()
    await seedPerson()
  })

  const seedOld = async (id: string) => {
    const createdAt = new Date(QUIET_NOW.getTime() - 40 * 86_400_000).toISOString()
    await getTestDb().insert(commitments).values({
      id, personId: 'p1', owner: 'me', content: `התחייבות ${id}`, source: 'whatsapp_dm', status: 'accepted', createdAt, updatedAt: createdAt,
    })
  }
  const closeOldCard = async (commitmentId: string) => {
    const at = new Date(QUIET_NOW.getTime() - 60 * 86_400_000).toISOString()
    await getTestDb().insert(harnessInsights).values({
      id: `old_${commitmentId}`, kind: 'stale_commitment', title: 'ישן', body: 'ב', severity: 'attention', score: 0.5, personId: 'p1',
      status: 'dismissed', closedBy: 'owner', closedReason: 'not_relevant', resolvedAt: at, dedupeKey: `stale_commitment:${commitmentId}`,
      generatedAt: at, createdAt: at, updatedAt: at,
    })
  }

  it('stays closed when the owner already dismissed every commitment on it', async () => {
    const db = getTestDb()
    await seedOld('c1')
    await seedOld('c2')
    await closeOldCard('c1')
    await closeOldCard('c2')
    await reasonAndPersist(db, QUIET_NOW)
    const [card] = await db.select().from(harnessInsights).where(eq(harnessInsights.dedupeKey, 'stale_commitment:p1'))
    expect(card.status).toBe('dismissed')
    expect(await listOpenInsights(db, { now: QUIET_NOW })).toHaveLength(0)
  })

  it('opens when there is a commitment the owner never saw, and marks it as the new one', async () => {
    const db = getTestDb()
    await seedOld('c1')
    await seedOld('c2')
    await closeOldCard('c1')
    await reasonAndPersist(db, QUIET_NOW)
    const [open] = await listOpenInsights(db, { now: QUIET_NOW })
    expect(open.kind).toBe('stale_commitment')
    expect(open.newItemIds).toEqual(['commitment:c2'])
    expect(open.commitmentCount).toBe(2)
  })
})

describe('feedback: mutes, modes, done', () => {
  beforeEach(async () => {
    await resetAll()
    await seedPerson()
  })

  const seedStale = async (id = 'c1') => {
    const createdAt = new Date(QUIET_NOW.getTime() - 40 * 86_400_000).toISOString()
    await getTestDb().insert(commitments).values({
      id, personId: 'p1', owner: 'me', content: 'לשלוח הצעת מחיר', source: 'whatsapp_dm', status: 'accepted', createdAt, updatedAt: createdAt,
    })
  }

  it('"טיפלתי" closes the commitments the card is about as done, unless asked not to', async () => {
    const caller = await createTestCaller()
    const db = getTestDb()
    await seedStale('c1')
    await seedStale('c2')
    await reasonAndPersist(db, QUIET_NOW)
    const [card] = await listOpenInsights(db, { now: QUIET_NOW })
    const result = await caller.harness.markActed({ id: card.id })
    expect(result.commitmentsClosed).toBe(2)
    expect((await db.select().from(commitments)).every((c) => c.status === 'done' && !!c.doneAt)).toBe(true)
    // The condition is gone, so the next runs do not bring the card back.
    await reasonAndPersist(db, new Date(QUIET_NOW.getTime() + 3600000))
    expect(await listOpenInsights(db, { now: QUIET_NOW })).toHaveLength(0)
  })

  it('"טיפלתי" with closeUnderlying off leaves the commitments open', async () => {
    const caller = await createTestCaller()
    const db = getTestDb()
    await seedStale()
    await reasonAndPersist(db, QUIET_NOW)
    const [card] = await listOpenInsights(db, { now: QUIET_NOW })
    expect((await caller.harness.markActed({ id: card.id, closeUnderlying: false })).commitmentsClosed).toBe(0)
    expect((await db.select().from(commitments))[0].status).toBe('accepted')
  })

  it('commitments.complete marks done and takes the commitment off its card', async () => {
    const caller = await createTestCaller()
    const db = getTestDb()
    await seedStale()
    await reasonAndPersist(db, QUIET_NOW)
    expect(await caller.commitments.complete({ id: 'c1' })).toEqual({ completed: true })
    expect(await caller.commitments.complete({ id: 'c1' })).toEqual({ completed: false })
    const [row] = await db.select().from(harnessInsights)
    expect(row).toMatchObject({ status: 'retired', closedBy: 'system', closedReason: 'source_closed' })
  })

  it('"never about this person" mutes the kind for the person only, and can be undone', async () => {
    const caller = await createTestCaller()
    const db = getTestDb()
    await seedPerson('p2', 'יוסי')
    await seedStale('c1')
    await db.insert(commitments).values({
      id: 'c_other', personId: 'p2', owner: 'me', content: 'אחר', source: 'whatsapp_dm', status: 'accepted',
      createdAt: new Date(QUIET_NOW.getTime() - 40 * 86_400_000).toISOString(), updatedAt: NOW_ISO,
    })
    // The router reads with the real clock, so this run does too.
    await reasonAndPersist(db)
    const cards = await caller.harness.insights({ limit: 20 })
    const dana = cards.find((c) => c.personId === 'p1')
    expect(dana?.muteLabel).toBe('דנה')
    expect((await caller.harness.dismissInsight({ id: dana!.id, muteEntity: true })).muted).toBe('דנה')

    // Far past any cooldown: without the mute the card would be back.
    const later = new Date(Date.now() + 60 * 86_400_000)
    await db.insert(commitments).values({
      id: 'c_new', personId: 'p1', owner: 'me', content: 'חדש', source: 'whatsapp_dm', status: 'accepted',
      createdAt: QUIET_NOW.toISOString(), updatedAt: QUIET_NOW.toISOString(),
    })
    const run = await runDetectorsDetailed(db, later)
    expect(run.drafts.filter((d) => d.kind === 'stale_commitment').map((d) => d.personId)).toEqual(['p2'])

    const [mute] = await caller.harness.mutes()
    expect(mute).toMatchObject({ kind: 'stale_commitment', entityNodeId: 'person:p1', label: 'דנה' })
    await caller.harness.removeMute({ id: mute.id })
    const after = await runDetectorsDetailed(db, later)
    expect(after.drafts.filter((d) => d.kind === 'stale_commitment').map((d) => d.personId).sort()).toEqual(['p1', 'p2'])
  })

  it('a mute follows the person through a merge', async () => {
    const db = getTestDb()
    await seedPerson('p2', 'דנה לוי')
    await addMute(db, 'stale_commitment', 'person:p1')
    await repointMutes(db, 'p1', 'p2')
    expect((await listMutes(db)).map((m) => m.entityNodeId)).toEqual(['person:p2'])
  })

  it('switching a kind to shadow hides its cards at once; live shows them; off closes them', async () => {
    const caller = await createTestCaller()
    const db = getTestDb()
    const T0 = new Date() // the router reads with the real clock
    await seedStale()
    await reasonAndPersist(db, T0)
    expect(await listOpenInsights(db, { now: T0 })).toHaveLength(1)

    await caller.harness.setDetectorMode({ kind: 'stale_commitment', mode: 'shadow' })
    expect(await listOpenInsights(db, { now: T0 })).toHaveLength(0)
    expect((await caller.harness.shadowInsights()).map((c) => c.kind)).toEqual(['stale_commitment'])
    // The mode holds across runs: the card keeps refreshing, unseen.
    await reasonAndPersist(db, new Date(T0.getTime() + 3600000))
    expect(await listOpenInsights(db, { now: T0 })).toHaveLength(0)

    await caller.harness.setDetectorMode({ kind: 'stale_commitment', mode: 'live' })
    expect(await listOpenInsights(db, { now: T0 })).toHaveLength(1)

    await caller.harness.setDetectorMode({ kind: 'stale_commitment', mode: 'off' })
    expect((await db.select().from(harnessInsights))[0].status).toBe('retired')
    await reasonAndPersist(db, new Date(T0.getTime() + 7200000))
    expect((await db.select().from(harnessInsights))[0].status).toBe('retired')
    await expect(caller.harness.setDetectorMode({ kind: 'nope', mode: 'off' })).rejects.toThrow()
  })

  it('counts what the owner did with each kind, and flags one that is almost never useful', async () => {
    const db = getTestDb()
    const at = (hoursAgo: number) => new Date(QUIET_NOW.getTime() - hoursAgo * 3600000).toISOString()
    const row = (i: number, extra: Partial<typeof harnessInsights.$inferInsert>) => ({
      id: `s${i}`, kind: 'cooling_with_open_loop', title: 't', body: 'b', severity: 'attention', score: 0.5, personId: null,
      dedupeKey: `k${i}`, generatedAt: at(200), createdAt: at(200), updatedAt: at(200), firstShownAt: at(150), ...extra,
    })
    await db.insert(harnessInsights).values([
      row(1, { status: 'acted', closedBy: 'owner', resolvedAt: at(100) }),
      ...Array.from({ length: 10 }, (_, i) => row(10 + i, { status: 'dismissed', closedBy: 'owner', resolvedAt: at(100) })),
      // Shown, left for more than 48 hours, then closed by the system: ignored.
      ...Array.from({ length: 5 }, (_, i) => row(30 + i, { status: 'retired', closedBy: 'system', resolvedAt: at(50) })),
      // Closed by the system an hour after it was shown: not held against the detector.
      row(50, { status: 'retired', closedBy: 'system', resolvedAt: at(149) }),
      // Never shown: not counted at all.
      row(51, { status: 'retired', closedBy: 'system', resolvedAt: at(50), firstShownAt: null }),
    ])
    const stat = (await detectorStats(db, QUIET_NOW)).find((s) => s.kind === 'cooling_with_open_loop')
    expect(stat).toMatchObject({ shown: 17, acted: 1, dismissed: 10, ignored: 5, suggestShadow: true })
    expect(stat?.usefulRate).toBeCloseTo(1 / 16)

    // The harness says so with one maintenance card; it changes nothing by itself.
    const run = await runDetectorsDetailed(db, QUIET_NOW)
    const notice = run.drafts.find((d) => d.kind === 'harness_detector_review')
    expect(notice?.body).toContain('cooling_with_open_loop')
    expect((await detectorStats(db, QUIET_NOW)).find((s) => s.kind === 'cooling_with_open_loop')?.mode).toBe('live')
  })
})

describe('harness_runs retention', () => {
  beforeEach(resetAll)

  it('a full run deletes ledger rows older than thirty days', async () => {
    const db = getTestDb()
    const oldStart = new Date(QUIET_NOW.getTime() - 40 * 86_400_000).toISOString()
    await db.insert(harnessRuns).values({ id: 'old', trigger: 'cron_full', lock: 'reason', status: 'ok', startedAt: oldStart, finishedAt: oldStart })
    await reasonAndPersist(db, QUIET_NOW, { trigger: 'cron_full' })
    expect((await db.select().from(harnessRuns)).some((r) => r.id === 'old')).toBe(false)
  })
})
