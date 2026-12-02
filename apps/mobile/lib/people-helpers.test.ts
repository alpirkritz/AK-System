import { describe, expect, it } from 'vitest'
import {
  EMPTY_PEOPLE_FILTERS,
  EMPTY_PERSON_FORM,
  appendPage,
  buildPeopleQuery,
  buildPersonPayload,
  countByProject,
  flattenWorlds,
  isAllQuickFilter,
  lastContactPresetToDates,
  linkedinUrl,
  mailtoUrl,
  nextSort,
  notionPageUrl,
  orderMeetingsUpcomingThenPast,
  parseCadenceDays,
  parseTags,
  personToForm,
  shortDateLabel,
  telUrl,
  toggleTag,
} from './people-helpers'

describe('personToForm', () => {
  it('fills blanks for missing columns and trims the last-contact timestamp to a day', () => {
    const form = personToForm({
      name: 'דנה',
      role: null,
      lastContact: '2026-03-09T10:00:00.000Z',
      contactFrequencyDays: 30,
      companyId: 'co1',
    })
    expect(form.name).toBe('דנה')
    expect(form.role).toBe('')
    expect(form.lastContact).toBe('2026-03-09')
    expect(form.contactFrequencyDays).toBe('30')
    expect(form.companyId).toBe('co1')
    expect(form.color).toBe('#2dd4bf')
  })
})

describe('buildPersonPayload', () => {
  it('omits empty fields instead of sending null or empty strings', () => {
    const payload = buildPersonPayload({ ...EMPTY_PERSON_FORM, name: '  דנה  ', role: '   ' })
    expect(payload.name).toBe('דנה')
    expect(payload.role).toBeUndefined()
    expect(payload.email).toBeUndefined()
    expect(payload.contactFrequencyDays).toBeUndefined()
    expect(payload.companyId).toBeNull()
    // No field other than companyId may be null: the server schema is `string().optional()`.
    for (const [key, value] of Object.entries(payload)) {
      if (key !== 'companyId') expect(value).not.toBeNull()
    }
  })

  it('carries the billing company and expertise through a save', () => {
    const payload = buildPersonPayload({
      ...EMPTY_PERSON_FORM,
      name: 'דנה',
      companyId: 'co1',
      expertIn: 'AI ,  מכירות',
      tags: 'a,a, b',
      contactFrequencyDays: '14',
    })
    expect(payload.companyId).toBe('co1')
    expect(payload.expertIn).toBe('AI, מכירות')
    expect(payload.tags).toBe('a, b')
    expect(payload.contactFrequencyDays).toBe(14)
  })
})

describe('parseCadenceDays', () => {
  it('accepts only positive whole numbers', () => {
    expect(parseCadenceDays('30')).toBe(30)
    expect(parseCadenceDays(' 7 ')).toBe(7)
    expect(parseCadenceDays('0')).toBeUndefined()
    expect(parseCadenceDays('-3')).toBeUndefined()
    expect(parseCadenceDays('2.5')).toBeUndefined()
    expect(parseCadenceDays('abc')).toBeUndefined()
    expect(parseCadenceDays('')).toBeUndefined()
  })
})

describe('tags', () => {
  it('parses, de-duplicates and toggles', () => {
    expect(parseTags(' a, b ,,a')).toEqual(['a', 'b'])
    expect(parseTags(null)).toEqual([])
    expect(toggleTag('a, b', 'b')).toBe('a')
    expect(toggleTag('a', ' c ')).toBe('a, c')
    expect(toggleTag('a', '  ')).toBe('a')
  })
})

describe('contact links', () => {
  it('builds a LinkedIn URL from a URL, a scheme-less URL or a handle', () => {
    expect(linkedinUrl('https://linkedin.com/in/dana')).toBe('https://linkedin.com/in/dana')
    expect(linkedinUrl('linkedin.com/in/dana')).toBe('https://linkedin.com/in/dana')
    expect(linkedinUrl('@dana')).toBe('https://www.linkedin.com/in/dana')
    expect(linkedinUrl('  ')).toBeNull()
  })

  it('builds tel and mailto links', () => {
    expect(telUrl('+972-50 000 0000')).toBe('tel:+972500000000')
    expect(telUrl('')).toBeNull()
    expect(mailtoUrl(' a@b.co ')).toBe('mailto:a@b.co')
    expect(mailtoUrl(null)).toBeNull()
  })
})

describe('people query', () => {
  const now = new Date('2026-06-15T12:00:00.000Z')

  it('maps last-contact presets to date bounds', () => {
    expect(lastContactPresetToDates('7d', now)).toEqual({ lastContactAfter: '2026-06-08' })
    expect(lastContactPresetToDates('30d', now)).toEqual({ lastContactAfter: '2026-05-16' })
    expect(lastContactPresetToDates('90d+', now)).toEqual({ lastContactBefore: '2026-03-17' })
    expect(lastContactPresetToDates('', now)).toEqual({})
  })

  it('leaves empty filters out of the request', () => {
    expect(buildPeopleQuery(EMPTY_PEOPLE_FILTERS, { sortBy: 'name', sortDir: 'asc' }, 1, now)).toEqual({
      page: 1,
      pageSize: 50,
      sortBy: 'name',
      sortDir: 'asc',
    })
  })

  it('sends active filters', () => {
    const query = buildPeopleQuery(
      { search: ' דנה ', tags: ['vc'], goal: 'Monthly', contactNow: true, lastContactPreset: '90d+' },
      { sortBy: 'lastContact', sortDir: 'desc' },
      3,
      now,
    )
    expect(query).toEqual({
      page: 3,
      pageSize: 50,
      sortBy: 'lastContact',
      sortDir: 'desc',
      search: 'דנה',
      tags: ['vc'],
      goal: 'Monthly',
      contactNow: true,
      lastContactBefore: '2026-03-17',
    })
  })

  it('knows when no quick filter is active', () => {
    expect(isAllQuickFilter({ ...EMPTY_PEOPLE_FILTERS, search: 'x' })).toBe(true)
    expect(isAllQuickFilter({ ...EMPTY_PEOPLE_FILTERS, goal: 'Monthly' })).toBe(false)
    expect(isAllQuickFilter({ ...EMPTY_PEOPLE_FILTERS, contactNow: true })).toBe(false)
  })

  it('flips the direction on the active field and resets on a new one', () => {
    expect(nextSort({ sortBy: 'name', sortDir: 'asc' }, 'name')).toEqual({ sortBy: 'name', sortDir: 'desc' })
    expect(nextSort({ sortBy: 'name', sortDir: 'desc' }, 'company')).toEqual({ sortBy: 'company', sortDir: 'asc' })
  })

  it('appends a page without repeating rows', () => {
    expect(appendPage([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'c' }]).map((r) => r.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('orderMeetingsUpcomingThenPast', () => {
  it('puts the soonest upcoming first and the newest past first', () => {
    const { upcoming, past } = orderMeetingsUpcomingThenPast(
      [
        { id: 'p1', date: '2026-06-01', time: '10:00' },
        { id: 'u2', date: '2026-06-20', time: '09:00' },
        { id: 'p2', date: '2026-06-10', time: '10:00' },
        { id: 'u1b', date: '2026-06-15', time: '14:00' },
        { id: 'u1a', date: '2026-06-15', time: '09:00' },
      ],
      '2026-06-15',
    )
    expect(upcoming.map((m) => m.id)).toEqual(['u1a', 'u1b', 'u2'])
    expect(past.map((m) => m.id)).toEqual(['p2', 'p1'])
  })
})

describe('small formatters', () => {
  it('formats a short date', () => {
    expect(shortDateLabel('2026-03-09')).toBe('9.3.26')
    expect(shortDateLabel('2026-03-09T10:00:00Z')).toBe('9.3.26')
    expect(shortDateLabel('אתמול')).toBe('אתמול')
    expect(shortDateLabel(null)).toBe('')
  })

  it('builds a Notion URL', () => {
    expect(notionPageUrl('ab-cd-12')).toBe('https://www.notion.so/abcd12')
  })

  it('counts rows per project', () => {
    const counts = countByProject([{ projectId: 'a' }, { projectId: 'a' }, { projectId: null }, {}, { projectId: 'b' }])
    expect(counts.get('a')).toBe(2)
    expect(counts.get('b')).toBe(1)
    expect(counts.size).toBe(2)
  })

  it('flattens worlds with their workspaces', () => {
    expect(
      flattenWorlds([
        { id: 'w1', name: 'עבודה', children: [{ id: 'c1', name: 'מוצר' }] },
        { id: 'w2', name: 'בית' },
      ]),
    ).toEqual([
      { id: 'w1', label: 'עבודה' },
      { id: 'c1', label: 'עבודה · מוצר' },
      { id: 'w2', label: 'בית' },
    ])
  })
})
