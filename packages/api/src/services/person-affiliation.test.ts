import { beforeEach, describe, expect, it } from 'vitest'
import { inArray } from 'drizzle-orm'
import { getDb, meetingPeople, meetings, people, personWorkspaces, workspaces } from '@ak-system/database'
import { listAffiliations } from './person-workspaces'
import { isPersonalOnly, pickConversationWorkspaces, resolveMeetingWorkspaces } from './person-affiliation'

const aff = (workspaceId: string, workspaceKind: string | null = 'employer') =>
  ({
    id: 'x',
    personId: 'p',
    workspaceId,
    workspaceName: workspaceId,
    workspaceColor: null,
    workspaceKind,
    relationshipType: 'colleague',
    reportsToPersonId: null,
    reportsToName: null,
    notes: null,
  })

describe('pickConversationWorkspaces', () => {
  it('an explicit meeting workspace wins', () => {
    expect(pickConversationWorkspaces('ws_a', new Map([['p1', [aff('ws_b')]]]))).toEqual(['ws_a'])
  })
  it('uses the worlds shared by every participant', () => {
    const m = new Map([
      ['dor', [aff('ws_dragon'), aff('ws_daz')]],
      ['shani', [aff('ws_dragon')]],
    ])
    expect(pickConversationWorkspaces(null, m)).toEqual(['ws_dragon'])
  })
  it('falls back to the union when nothing is shared, and to empty with nobody', () => {
    const m = new Map([['a', [aff('ws_1')]], ['b', [aff('ws_2')]]])
    expect(pickConversationWorkspaces(null, m)).toEqual(['ws_1', 'ws_2'])
    expect(pickConversationWorkspaces(null, new Map())).toEqual([])
  })
})

describe('isPersonalOnly', () => {
  it('is true only when every world is personal', () => {
    expect(isPersonalOnly(['personal'])).toBe(true)
    expect(isPersonalOnly(['personal', 'employer'])).toBe(false)
    expect(isPersonalOnly([])).toBe(false)
  })
})

describe('a person in two worlds', () => {
  const db = getDb()
  const WS = ['ws_aff_dragon', 'ws_aff_daz']
  const PEOPLE = ['p_aff_dor']
  const MEETING = 'm_aff_1'

  beforeEach(async () => {
    const now = new Date().toISOString()
    await db.delete(meetingPeople).where(inArray(meetingPeople.meetingId, [MEETING]))
    await db.delete(meetings).where(inArray(meetings.id, [MEETING]))
    await db.delete(personWorkspaces).where(inArray(personWorkspaces.personId, PEOPLE))
    await db.delete(people).where(inArray(people.id, PEOPLE))
    await db.delete(workspaces).where(inArray(workspaces.id, WS))
    await db.insert(workspaces).values([
      { id: WS[0]!, name: 'Dragontail', kind: 'employer', createdAt: now, updatedAt: now },
      { id: WS[1]!, name: 'DAZ', kind: 'own_company', createdAt: now, updatedAt: now },
    ])
    await db.insert(people).values({ id: PEOPLE[0]!, name: 'Dor Perez', status: 'confirmed', source: 'manual', createdAt: now })
    await db.insert(personWorkspaces).values(
      WS.map((workspaceId, i) => ({ id: `pw_aff_${i}`, personId: PEOPLE[0]!, workspaceId, relationshipType: 'colleague', createdAt: now, updatedAt: now })),
    )
    await db.insert(meetings).values({ id: MEETING, title: '1:1', date: '2026-11-20', time: '10:00', createdAt: now, updatedAt: now })
    await db.insert(meetingPeople).values({ meetingId: MEETING, personId: PEOPLE[0]! })
  })

  it('exposes both affiliations', async () => {
    const map = await listAffiliations(db, PEOPLE)
    expect(map.get(PEOPLE[0]!)!.map((a) => a.workspaceName).sort()).toEqual(['DAZ', 'Dragontail'])
  })

  it('keeps both worlds for a meeting with no explicit workspace', async () => {
    expect(await resolveMeetingWorkspaces(db, MEETING)).toEqual([...WS].sort())
  })
})
