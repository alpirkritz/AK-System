import { beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { people, personAliases, personWorkspaces, workspaces } from '@ak-system/database'
import { createTestCaller, getTestDb } from '../test-utils'
import { addAlias } from './person-resolution'
import { ensureSelfPerson } from './self-person'
import {
  buildOrgContext,
  displayNameFromChart,
  findMentions,
  importOrgChart,
  loadOrgChart,
  relationToSelf,
  translitKey,
  type OrgChartRow,
} from './org-chart'

const ROWS: OrgChartRow[] = [
  { name: 'Blankenship, Dave' },
  { name: 'Bachar, Itzik', supervisor: 'Blankenship, Dave', location: 'Israel', type: 'FTE', title: 'VP R&D', aliases: ['איציק בכר', 'Itzik'] },
  { name: 'Kotin, David', supervisor: 'Bachar, Itzik', location: 'Israel', type: 'FTE', aliases: ['דוד', 'דוד קוטין', 'טינקו', 'Tinko'] },
  { name: 'Kritzler, Alpir', supervisor: 'Kotin, David', location: 'Israel', type: 'FTE' },
  { name: 'Asaraf, Shani', supervisor: 'Kritzler, Alpir', location: 'Israel', type: 'FTE' },
  { name: 'Perez, Dor', supervisor: 'Kotin, David', location: 'Israel', type: 'FTE' },
  { name: 'Zamir, Tal', supervisor: 'Kotin, David', location: 'Israel', type: 'FTE' },
  { name: 'Bachar, Tal', supervisor: 'Klein, Guy', location: 'US', type: 'Contractor' },
  { name: 'Klein, Guy', supervisor: 'Bachar, Itzik', location: 'US', type: 'FTE' },
  { name: 'Tiefermann, Sam' },
  { name: 'Matan, Eden', supervisor: 'Tiefermann, Sam', type: 'FTE' },
]

describe('org chart', () => {
  const db = getTestDb()

  beforeEach(async () => {
    await createTestCaller()
    await db.delete(personWorkspaces)
    await db.delete(personAliases)
    await db.delete(people)
    await db.delete(workspaces)
    const now = new Date().toISOString()
    await db.insert(workspaces).values([
      { id: 'ws_dragontail', name: 'Dragontail', kind: 'employer', createdAt: now, updatedAt: now },
      { id: 'ws_daz', name: 'DAZ', kind: 'own_company', createdAt: now, updatedAt: now },
    ])
  })

  it('flips "Last, First" names', () => {
    expect(displayNameFromChart('Kotin, David')).toBe('David Kotin')
    expect(displayNameFromChart('Duy')).toBe('Duy')
  })

  it('imports only the subtree under the root, with aliases, and is idempotent', async () => {
    const first = await importOrgChart(db, { worldId: 'ws_dragontail', rows: ROWS, rootName: 'Bachar, Itzik' })
    expect(first.skippedOutsideRoot).toBe(3) // Dave, Sam, Eden
    expect(first.created).toContain('David Kotin')
    expect(first.created).not.toContain('Dave Blankenship')
    const again = await importOrgChart(db, { worldId: 'ws_dragontail', rows: ROWS, rootName: 'Bachar, Itzik' })
    expect(again.created).toHaveLength(0)
    const all = await db.select().from(people)
    expect(all.filter((p) => p.name === 'David Kotin')).toHaveLength(1)
    const [tinko] = await db.select().from(personAliases).where(eq(personAliases.alias, 'טינקו'))
    expect(tinko).toBeTruthy()
  })

  it('reuses an existing person by name or alias instead of duplicating', async () => {
    const now = new Date().toISOString()
    await db.insert(people).values({ id: 'p_existing_dor', name: 'דור פרץ', status: 'confirmed', source: 'manual', createdAt: now })
    await addAlias(db, 'p_existing_dor', 'Dor Perez', 'manual')
    await importOrgChart(db, { worldId: 'ws_dragontail', rows: ROWS, rootName: 'Bachar, Itzik' })
    const dors = (await db.select().from(people)).filter((p) => /dor|דור/i.test(p.name))
    expect(dors).toHaveLength(1)
    const [row] = await db.select().from(personWorkspaces).where(eq(personWorkspaces.personId, 'p_existing_dor'))
    expect(row?.workspaceId).toBe('ws_dragontail')
  })

  it('links an existing Hebrew contact to the English chart name without duplicating', async () => {
    const now = new Date().toISOString()
    await db.insert(people).values([
      { id: 'p_he_dor', name: 'דור פרץ', status: 'confirmed', source: 'manual', createdAt: now },
      { id: 'p_he_other', name: 'דור כהן', status: 'confirmed', source: 'manual', createdAt: now },
    ])
    const res = await importOrgChart(db, { worldId: 'ws_dragontail', rows: ROWS, rootName: 'Bachar, Itzik' })
    expect(res.linkedAcrossScripts).toEqual([{ name: 'Dor Perez', existing: 'דור פרץ' }])
    const [alias] = await db.select().from(personAliases).where(eq(personAliases.personId, 'p_he_dor'))
    expect(alias?.alias).toBe('Dor Perez')
    expect((await db.select().from(people)).filter((p) => /perez|פרץ/i.test(p.name))).toHaveLength(1)
  })

  it('translit key matches across scripts but not different people', () => {
    expect(translitKey('Dor Perez')).toBe(translitKey('דור פרץ'))
    expect(translitKey('Itzik Bachar')).toBe(translitKey('איציק בכר'))
    expect(translitKey('David Kotin')).toBe(translitKey('דוד קוטין'))
    expect(translitKey('Dor Perez')).not.toBe(translitKey('דור כהן'))
    expect(translitKey('Duy')).toBeNull()
  })

  it('links a chart row to an exact existing person via existingName, adding the full name as alias', async () => {
    const now = new Date().toISOString()
    await db.insert(people).values([
      { id: 'p_matti', name: 'Matti', status: 'confirmed', source: 'manual', createdAt: now },
      { id: 'p_bar', name: 'Bar Ramot', status: 'confirmed', source: 'manual', createdAt: now },
    ])
    const rows = [...ROWS, { name: 'Brand, Matityahu', supervisor: 'Kotin, David', location: 'Israel', type: 'FTE', existingName: 'Matti' }, { name: 'Nobody, Here', supervisor: 'Kotin, David', existingName: 'Missing Person' }]
    const res = await importOrgChart(db, { worldId: 'ws_dragontail', rows, rootName: 'Bachar, Itzik' })
    expect(res.linkedAcrossScripts).toContainEqual({ name: 'Matityahu Brand', existing: 'Matti' })
    expect(res.ambiguous.map((a) => a.name)).toContain('Here Nobody')
    expect((await db.select().from(people)).filter((p) => /matti/i.test(p.name))).toHaveLength(1)
    const [row] = await db.select().from(personWorkspaces).where(eq(personWorkspaces.personId, 'p_matti'))
    expect(row?.workspaceId).toBe('ws_dragontail')
  })

  it('changes a manager from the app and refuses a cycle', async () => {
    const caller = await createTestCaller()
    await importOrgChart(db, { worldId: 'ws_dragontail', rows: ROWS, rootName: 'Bachar, Itzik' })
    const chart = (await loadOrgChart(db, 'ws_dragontail'))!
    const id = (n: string) => chart.members.find((m) => m.name === n)!.personId
    await caller.orgChart.updateMember({ personId: id('Shani Asaraf'), worldId: 'ws_dragontail', reportsToPersonId: id('Dor Perez') })
    const after = (await loadOrgChart(db, 'ws_dragontail'))!.members.find((m) => m.name === 'Shani Asaraf')!
    expect(after.managerId).toBe(id('Dor Perez'))
    await expect(
      caller.orgChart.updateMember({ personId: id('Itzik Bachar'), worldId: 'ws_dragontail', reportsToPersonId: id('Shani Asaraf') }),
    ).rejects.toThrow(/מעגל/)
    await caller.orgChart.updateMember({ personId: id('Shani Asaraf'), worldId: 'ws_dragontail', reportsToPersonId: null })
    expect((await loadOrgChart(db, 'ws_dragontail'))!.members.find((m) => m.name === 'Shani Asaraf')!.managerId).toBeNull()
  })

  it('keeps a title typed in the app when the chart cell is empty', async () => {
    await importOrgChart(db, { worldId: 'ws_dragontail', rows: ROWS, rootName: 'Bachar, Itzik' })
    const chart = (await loadOrgChart(db, 'ws_dragontail'))!
    const kotin = chart.members.find((m) => m.name === 'David Kotin')!
    await db.update(personWorkspaces).set({ title: 'VP Engineering' }).where(eq(personWorkspaces.personId, kotin.personId))
    await importOrgChart(db, { worldId: 'ws_dragontail', rows: ROWS, rootName: 'Bachar, Itzik' })
    const after = (await loadOrgChart(db, 'ws_dragontail'))!.members.find((m) => m.name === 'David Kotin')!
    expect(after.title).toBe('VP Engineering')
  })

  it('computes relations to Alpir', async () => {
    await importOrgChart(db, { worldId: 'ws_dragontail', rows: ROWS, rootName: 'Bachar, Itzik' })
    const chart = (await loadOrgChart(db, 'ws_dragontail'))!
    const rel = (n: string) => relationToSelf(chart, chart.members.find((m) => m.name === n)!.personId)
    expect(rel('David Kotin')).toBe('manager')
    expect(rel('Itzik Bachar')).toBe('skip-level')
    expect(rel('Shani Asaraf')).toBe('direct report')
    expect(rel('Dor Perez')).toBe('peer')
    expect(rel('Guy Klein')).toBe('other branch')
    expect((await ensureSelfPerson(db)).id).toBe(chart.selfId)
  })

  it('finds people by any nickname and flags ambiguous first names', async () => {
    await importOrgChart(db, { worldId: 'ws_dragontail', rows: ROWS, rootName: 'Bachar, Itzik' })
    const chart = (await loadOrgChart(db, 'ws_dragontail'))!
    for (const text of ['דיברתי עם טינקו אתמול', 'meeting with david kotin', 'Tinko said no', 'דוד ביקש עדכון']) {
      expect(findMentions(chart, text).matched.map((m) => m.name)).toContain('David Kotin')
    }
    const amb = findMentions(chart, 'Tal will join')
    expect(amb.matched).toHaveLength(0)
    expect(amb.ambiguous[0]!.candidates.map((c) => c.name).sort()).toEqual(['Tal Bachar', 'Tal Zamir'])
  })

  it('does not leak Dragontail facts into other worlds, and tags every block with its world', async () => {
    await importOrgChart(db, { worldId: 'ws_dragontail', rows: ROWS, rootName: 'Bachar, Itzik' })
    expect(await buildOrgContext(db, { workspaceId: 'ws_daz', text: 'טינקו' })).toBe('')
    const block = await buildOrgContext(db, { workspaceId: 'ws_dragontail', text: 'טינקו' })
    expect(block).toContain('Applies ONLY to Dragontail')
    expect(block).toContain('המנהל הישיר שלך')
    expect(block).toContain('תפקיד לא ידוע')
    expect(await buildOrgContext(db, { text: 'x' })).toContain('Dragontail')
  })

  it('a person can sit in two worlds with different titles', async () => {
    await importOrgChart(db, { worldId: 'ws_dragontail', rows: ROWS, rootName: 'Bachar, Itzik' })
    const dor = (await db.select().from(people).where(eq(people.name, 'Dor Perez')))[0]!
    const now = new Date().toISOString()
    await db.insert(personWorkspaces).values({ id: 'pw_x', personId: dor.id, workspaceId: 'ws_daz', relationshipType: 'partner', title: 'Co-founder', createdAt: now, updatedAt: now })
    const rows = await db.select().from(personWorkspaces).where(eq(personWorkspaces.personId, dor.id))
    expect(rows.map((r) => r.workspaceId).sort()).toEqual(['ws_daz', 'ws_dragontail'])
  })
})
