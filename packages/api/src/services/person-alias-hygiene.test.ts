import { beforeEach, describe, expect, it } from 'vitest'
import { inArray } from 'drizzle-orm'
import { getDb, people, personAliases } from '@ak-system/database'
import { isSpeakerLabel } from '@ak-system/types'
import { addAlias, resolvePerson } from './person-resolution'

const ID = 'p_alias_tinko'

describe('speaker labels are not aliases', () => {
  it('recognises diarization slots in Hebrew and English', () => {
    for (const label of ['דובר 2', 'דוברת 1', 'Speaker 3', 'speaker_4', 'SPEAKER 10']) {
      expect(isSpeakerLabel(label)).toBe(true)
    }
    for (const name of ['דוד קוטין', 'Tinko', 'דובר חדשות', 'Speaker Ben']) {
      expect(isSpeakerLabel(name)).toBe(false)
    }
  })
})

describe('one person, many names', () => {
  const db = getDb()

  beforeEach(async () => {
    await db.delete(personAliases).where(inArray(personAliases.personId, [ID]))
    await db.delete(people).where(inArray(people.id, [ID]))
    await db.insert(people).values({
      id: ID,
      name: 'Tinko (David Kotin)',
      status: 'confirmed',
      source: 'manual',
      createdAt: new Date().toISOString(),
    })
  })

  it('refuses to learn "דובר 2" as an alias', async () => {
    expect(await addAlias(db, ID, 'דובר 2', 'sync')).toBe(false)
    const rows = await db.select().from(personAliases).where(inArray(personAliases.personId, [ID]))
    expect(rows).toHaveLength(0)
  })

  it('resolves Hebrew and English spellings to the same person', async () => {
    for (const alias of ['דוד קוטין', 'David Kotin', 'טינקו', 'Tinko']) {
      await addAlias(db, ID, alias, 'manual')
    }
    for (const spelling of ['דוד קוטין', 'David Kotin', 'טינקו', 'Tinko']) {
      const hit = await resolvePerson(db, { name: spelling })
      expect(hit.kind, spelling).toBe('match')
      expect(hit.kind === 'match' ? hit.personId : null, spelling).toBe(ID)
    }
  })
})
