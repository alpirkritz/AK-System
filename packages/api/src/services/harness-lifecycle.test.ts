import { describe, expect, it } from 'vitest'
import {
  insightFactsHash,
  ownerClosedReopens,
  planLifecycle,
  type KindRunStatus,
  type LifecycleDraft,
  type LifecycleRow,
} from './harness-lifecycle'
import { kindConfig } from './harness-registry'

const NOW = new Date('2026-11-30T10:00:00.000Z')
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86400000).toISOString()
const hoursAgo = (n: number) => new Date(NOW.getTime() - n * 3600000).toISOString()
const inDays = (n: number) => new Date(NOW.getTime() + n * 86400000).toISOString()

function draft(overrides: Partial<LifecycleDraft> = {}): LifecycleDraft {
  return {
    kind: 'stale_commitment',
    title: 'כותרת',
    body: 'גוף',
    severity: 'attention',
    score: 0.5,
    personId: null,
    sources: [],
    dedupeKey: 'stale_commitment:c1',
    ttlDays: 7,
    materialKey: ['commitment:c1'],
    facts: [],
    ...overrides,
  }
}

function row(overrides: Partial<LifecycleRow> = {}): LifecycleRow {
  return {
    id: 'r1',
    kind: 'stale_commitment',
    dedupeKey: 'stale_commitment:c1',
    status: 'open',
    severity: 'attention',
    title: 'כותרת',
    body: 'גוף',
    score: 0.5,
    factsHash: null,
    materialKey: ['commitment:c1'],
    closedMaterialKey: null,
    closedBy: null,
    closedReason: null,
    resolvedAt: null,
    updatedAt: daysAgo(1),
    snoozedUntil: null,
    expiresAt: inDays(5),
    clearStreak: 0,
    episode: 1,
    notifiedAt: null,
    ...overrides,
  }
}

const ok = (kinds: string[]): Map<string, KindRunStatus> => new Map(kinds.map((k) => [k, { ok: true, truncated: false }]))
const types = (actions: ReturnType<typeof planLifecycle>) => actions.map((a) => a.type)

describe('planLifecycle — a draft fires', () => {
  it('inserts a card that has no row', () => {
    expect(types(planLifecycle([], [draft()], ok(['stale_commitment']), NOW))).toEqual(['insert'])
  })

  it('refreshes an open card', () => {
    expect(types(planLifecycle([row()], [draft()], ok(['stale_commitment']), NOW))).toEqual(['refresh'])
  })

  it('reopens a retired card, and clears the notified mark only after a day away', () => {
    const long = planLifecycle([row({ status: 'retired', closedBy: 'system', resolvedAt: daysAgo(3) })], [draft()], ok([]), NOW)
    expect(long[0]).toMatchObject({ type: 'reopen', clearNotified: true })
    const short = planLifecycle([row({ status: 'retired', closedBy: 'system', resolvedAt: hoursAgo(2) })], [draft()], ok([]), NOW)
    expect(short[0]).toMatchObject({ type: 'reopen', clearNotified: false })
  })

  it('keeps an owner-closed card closed inside the cooldown, whatever changed', () => {
    const closed = row({ status: 'dismissed', closedBy: 'owner', closedReason: 'not_relevant', resolvedAt: daysAgo(3), closedMaterialKey: ['commitment:c1'] })
    const withNew = draft({ materialKey: ['commitment:c1', 'commitment:c2'] })
    expect(types(planLifecycle([closed], [withNew], ok([]), NOW))).toEqual(['touch'])
  })

  it('new_entity: after the cooldown, returns only when there is an item the owner has not closed', () => {
    const closed = row({ status: 'acted', closedBy: 'owner', closedReason: 'acted', resolvedAt: daysAgo(20), closedMaterialKey: ['commitment:c1'] })
    expect(types(planLifecycle([closed], [draft()], ok([]), NOW))).toEqual(['touch'])
    expect(types(planLifecycle([closed], [draft({ materialKey: ['commitment:c1', 'commitment:c2'] })], ok([]), NOW))).toEqual(['reopen'])
  })

  it('threshold: needs at least three new items, or half the closed set if that is more', () => {
    const cfg = kindConfig('reply_backlog')
    const closedIds = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    const closed = row({ kind: 'reply_backlog', status: 'dismissed', closedBy: 'owner', resolvedAt: daysAgo(10), closedMaterialKey: closedIds })
    const d = (extra: string[]) => draft({ kind: 'reply_backlog', materialKey: [...closedIds, ...extra] })
    expect(ownerClosedReopens(closed, d(['n1', 'n2', 'n3']), cfg, NOW)).toBe(false) // half of 8 is 4
    expect(ownerClosedReopens(closed, d(['n1', 'n2', 'n3', 'n4']), cfg, NOW)).toBe(true)
    const small = { ...closed, closedMaterialKey: ['a', 'b'] }
    expect(ownerClosedReopens(small, draft({ kind: 'reply_backlog', materialKey: ['a', 'n1', 'n2'] }), cfg, NOW)).toBe(false)
    expect(ownerClosedReopens(small, draft({ kind: 'reply_backlog', materialKey: ['n1', 'n2', 'n3'] }), cfg, NOW)).toBe(true)
  })

  it('cooldown_only: returns after the cooldown when the condition still holds', () => {
    const cfg = kindConfig('cooling_with_open_loop')
    const closed = row({ kind: 'cooling_with_open_loop', status: 'dismissed', closedBy: 'owner', closedMaterialKey: ['commitment:c1'] })
    expect(ownerClosedReopens({ ...closed, resolvedAt: daysAgo(29) }, draft({ kind: 'cooling_with_open_loop' }), cfg, NOW)).toBe(false)
    expect(ownerClosedReopens({ ...closed, resolvedAt: daysAgo(31) }, draft({ kind: 'cooling_with_open_loop' }), cfg, NOW)).toBe(true)
  })

  it('a card dismissed as wrong never returns for the same items, under any rule', () => {
    const cfg = kindConfig('cooling_with_open_loop')
    const wrong = row({
      kind: 'cooling_with_open_loop', status: 'dismissed', closedBy: 'owner', closedReason: 'wrong',
      resolvedAt: daysAgo(200), closedMaterialKey: ['commitment:c1'],
    })
    expect(ownerClosedReopens(wrong, draft({ kind: 'cooling_with_open_loop' }), cfg, NOW)).toBe(false)
    expect(ownerClosedReopens(wrong, draft({ kind: 'cooling_with_open_loop', materialKey: ['commitment:c9'] }), cfg, NOW)).toBe(true)
  })

  it('a row closed before the lifecycle existed (unknown closed set) may return once its cooldown has passed', () => {
    const legacy = row({ kind: 'unpaid_invoice', status: 'dismissed', closedBy: 'owner', closedMaterialKey: null })
    const d = draft({ kind: 'unpaid_invoice', materialKey: ['invoice:i1'] })
    expect(ownerClosedReopens({ ...legacy, resolvedAt: daysAgo(2) }, d, kindConfig('unpaid_invoice'), NOW)).toBe(false)
    expect(ownerClosedReopens({ ...legacy, resolvedAt: daysAgo(15) }, d, kindConfig('unpaid_invoice'), NOW)).toBe(true)
  })

  it('a new row inherits a recent owner close of its old key', () => {
    const d = draft({ kind: 'priority_neglected', dedupeKey: 'priority_neglected:pr1', materialKey: ['2026-W49'] })
    const recent = planLifecycle([], [d], ok([]), NOW, new Map([['priority_neglected:pr1', { closedAt: daysAgo(5) }]]))
    expect(recent[0]).toMatchObject({ type: 'insert', closed: { resolvedAt: daysAgo(5) } })
    const old = planLifecycle([], [d], ok([]), NOW, new Map([['priority_neglected:pr1', { closedAt: daysAgo(30) }]]))
    expect(old[0]).toMatchObject({ type: 'insert', draft: d })
    expect((old[0] as { closed?: unknown }).closed).toBeUndefined()
  })

  it('a per-person card inherits the commitments the owner closed one by one', () => {
    const d = draft({ dedupeKey: 'stale_commitment:p1', materialKey: ['commitment:c1', 'commitment:c2'] })
    // Both were closed long ago: nothing new, so the new card starts closed whatever the date.
    const same = planLifecycle([], [d], ok([]), NOW, new Map([['stale_commitment:p1', { closedAt: daysAgo(90), closedIds: ['commitment:c1', 'commitment:c2'] }]]))
    expect(same[0]).toMatchObject({ type: 'insert', closed: { resolvedAt: daysAgo(90) }, closedMaterialKey: ['commitment:c1', 'commitment:c2'] })
    // One of them is new since: the card opens, and remembers what was already closed.
    const withNew = planLifecycle([], [d], ok([]), NOW, new Map([['stale_commitment:p1', { closedAt: daysAgo(90), closedIds: ['commitment:c1'] }]]))
    expect(withNew[0]).toMatchObject({ type: 'insert', closedMaterialKey: ['commitment:c1'] })
    expect((withNew[0] as { closed?: unknown }).closed).toBeUndefined()
  })
})

describe('planLifecycle — a card did not fire', () => {
  it('needs two clean runs to retire', () => {
    const first = planLifecycle([row()], [], ok(['stale_commitment']), NOW)
    expect(first[0]).toMatchObject({ type: 'streak', clearStreak: 1 })
    const second = planLifecycle([row({ clearStreak: 1 })], [], ok(['stale_commitment']), NOW)
    expect(second[0]).toMatchObject({ type: 'retire', reason: 'condition_cleared' })
  })

  it('does nothing when the detector failed or was skipped', () => {
    const failed = new Map<string, KindRunStatus>([['stale_commitment', { ok: false, truncated: false }]])
    expect(planLifecycle([row({ clearStreak: 1 })], [], failed, NOW)).toEqual([])
  })

  it('does nothing when the detector hit a limit: absence from a truncated list proves nothing', () => {
    const truncated = new Map<string, KindRunStatus>([['stale_commitment', { ok: true, truncated: true }]])
    expect(planLifecycle([row()], [], truncated, NOW)).toEqual([])
  })

  it('does nothing for a kind no detector reported on', () => {
    expect(planLifecycle([row()], [], ok(['unpaid_invoice']), NOW)).toEqual([])
  })

  it('retires a date-keyed card on the first clean run', () => {
    const r = row({ kind: 'calendar_overload', dedupeKey: 'calendar_overload:2026-11-30' })
    expect(planLifecycle([r], [], ok(['calendar_overload']), NOW)[0]).toMatchObject({ type: 'retire', reason: 'condition_cleared' })
  })

  it('never retires the weekly narrative by absence, only by its expiry', () => {
    const r = row({ kind: 'relationship_coaching', dedupeKey: 'relationship_coaching:p1:2026-W49' })
    expect(planLifecycle([r], [], ok(['relationship_coaching']), NOW)).toEqual([])
    expect(planLifecycle([{ ...r, expiresAt: hoursAgo(1) }], [], ok(['relationship_coaching']), NOW)[0]).toMatchObject({ type: 'retire', reason: 'expired' })
  })

  it('expires an open card past its time even when its detector could not answer', () => {
    const failed = new Map<string, KindRunStatus>([['stale_commitment', { ok: false, truncated: false }]])
    expect(planLifecycle([row({ expiresAt: hoursAgo(1) })], [], failed, NOW)[0]).toMatchObject({ type: 'retire', reason: 'expired' })
  })

  it('leaves closed rows alone', () => {
    expect(planLifecycle([row({ status: 'dismissed' }), row({ id: 'r2', dedupeKey: 'k2', status: 'retired' })], [], ok(['stale_commitment']), NOW)).toEqual([])
  })
})

describe('planLifecycle — snoozed cards', () => {
  const snoozed = (overrides: Partial<LifecycleRow> = {}) => row({ status: 'snoozed', snoozedUntil: inDays(2), ...overrides })

  it('keeps sleeping and refreshes its facts while nothing material changed', () => {
    expect(types(planLifecycle([snoozed()], [draft()], ok([]), NOW))).toEqual(['snooze_refresh'])
  })

  it('wakes when its time has come', () => {
    expect(types(planLifecycle([snoozed({ snoozedUntil: hoursAgo(1) })], [draft()], ok([]), NOW))).toEqual(['wake'])
  })

  it('wakes early when it turns urgent', () => {
    expect(types(planLifecycle([snoozed()], [draft({ severity: 'urgent' })], ok([]), NOW))).toEqual(['wake'])
  })

  it('wakes early when a new item joined since it was snoozed', () => {
    expect(types(planLifecycle([snoozed()], [draft({ materialKey: ['commitment:c1', 'commitment:c2'] })], ok([]), NOW))).toEqual(['wake'])
  })

  it('does not disappear while asleep, even if the condition cleared', () => {
    expect(planLifecycle([snoozed()], [], ok(['stale_commitment']), NOW)).toEqual([])
  })

  it('retires at wake time when the detector is clear, and waits when the detector could not answer', () => {
    const due = snoozed({ snoozedUntil: hoursAgo(1) })
    expect(planLifecycle([due], [], ok(['stale_commitment']), NOW)[0]).toMatchObject({ type: 'retire' })
    const failed = new Map<string, KindRunStatus>([['stale_commitment', { ok: false, truncated: false }]])
    expect(planLifecycle([due], [], failed, NOW)).toEqual([])
  })
})

describe('insightFactsHash', () => {
  const base = { kind: 'stale_commitment', severity: 'attention' as const, materialKey: ['commitment:c1'] }

  it('does not change as a day counter ticks inside a bucket', () => {
    const a = insightFactsHash({ ...base, title: 'התחייבות פתוחה 22 ימים', body: 'x' })
    const b = insightFactsHash({ ...base, title: 'התחייבות פתוחה 25 ימים', body: 'x' })
    const c = insightFactsHash({ ...base, title: 'התחייבות פתוחה 31 ימים', body: 'x' })
    expect(a).toBe(b)
    expect(a).not.toBe(c)
  })

  it('changes when a stated number, the severity or the items change', () => {
    const a = insightFactsHash({ ...base, title: '3 שיחות', body: 'x' })
    expect(insightFactsHash({ ...base, title: '4 שיחות', body: 'x' })).not.toBe(a)
    expect(insightFactsHash({ ...base, severity: 'urgent', title: '3 שיחות', body: 'x' })).not.toBe(a)
    expect(insightFactsHash({ ...base, materialKey: ['commitment:c2'], title: '3 שיחות', body: 'x' })).not.toBe(a)
  })

  it('ignores the order of the items', () => {
    expect(insightFactsHash({ ...base, materialKey: ['b', 'a'], title: 't', body: 'x' })).toBe(
      insightFactsHash({ ...base, materialKey: ['a', 'b'], title: 't', body: 'x' }),
    )
  })
})
