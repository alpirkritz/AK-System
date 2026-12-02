import { describe, expect, it } from 'vitest'
import {
  evidenceLabel,
  isHttpUrl,
  memoryLinkText,
  memoryListFilter,
  oneOnOneInviteUrl,
  parseIsoDate,
  personSection,
  phoneFromJid,
  resolveSourceLink,
  senderLabel,
  toIsoDate,
  trendLabel,
} from './secondary-format'

describe('personSection', () => {
  it('follows the web board split', () => {
    expect(personSection({})).toBe('thin')
    expect(personSection({ attention: { status: null, suppressed: null } })).toBe('thin')
    expect(personSection({ attention: { status: 'needs_1on1', suppressed: null } })).toBe('needs')
    expect(personSection({ attention: { status: 'needs_1on1', suppressed: 'acknowledged' } })).toBe('handled')
    expect(personSection({ attention: { status: 'needs_1on1', suppressed: 'scheduled' } })).toBe('handled')
    expect(personSection({ attention: { status: 'good', suppressed: null } })).toBe('good')
    expect(personSection({ attention: { status: 'steady', suppressed: null } })).toBe('steady')
  })
})

describe('oneOnOneInviteUrl', () => {
  it('invites the person when an email is known', () => {
    const url = oneOnOneInviteUrl('דן כהן', 'dan@example.com')
    expect(url.startsWith('https://calendar.google.com/calendar/render?action=TEMPLATE&text=')).toBe(true)
    expect(decodeURIComponent(url)).toContain('text=1:1 דן כהן')
    expect(url).toContain('&add=dan%40example.com')
  })
  it('leaves the guest out without an email', () => {
    expect(oneOnOneInviteUrl('Dan', null)).not.toContain('add=')
  })
})

describe('trendLabel', () => {
  it('names the trend, or the progress towards one', () => {
    expect(trendLabel({ trend: 'cooling' }, 'person')).toBe('מתקרר')
    expect(trendLabel({ trend: 'stable' }, 'circle')).toBe('יציב')
    expect(trendLabel({ trend: null, count: 2, minForTrend: 4 }, 'person')).toBe('2/4 שיחות')
    expect(trendLabel({ trend: null, count: 1, minForTrend: 4 }, 'circle')).toBe('1/4 מפגשים')
  })
})

describe('resolveSourceLink', () => {
  it('maps the web meeting path to the app route', () => {
    expect(resolveSourceLink('/meetings/m123')).toEqual({ kind: 'route', href: '/meeting/m123' })
  })
  it('keeps absolute URLs external', () => {
    expect(resolveSourceLink('https://mail.google.com/mail/u/0/#all/abc')).toEqual({
      kind: 'url',
      url: 'https://mail.google.com/mail/u/0/#all/abc',
    })
  })
  it('ignores what it cannot open', () => {
    expect(resolveSourceLink(null)).toBeNull()
    expect(resolveSourceLink('/people?person=1')).toBeNull()
  })
})

describe('unknown sender', () => {
  it('hides raw JIDs and formats Israeli numbers', () => {
    expect(senderLabel('12345@lid')).toBeNull()
    expect(senderLabel('דנה')).toBe('דנה')
    expect(phoneFromJid('972501234567@s.whatsapp.net')).toBe('0501234567')
    expect(phoneFromJid('14155550100:12@s.whatsapp.net')).toBe('14155550100')
    expect(phoneFromJid('12345@lid')).toBeNull()
  })
})

describe('dates', () => {
  it('round-trips a local date', () => {
    const d = parseIsoDate('2026-03-07')
    expect(d).not.toBeNull()
    expect(toIsoDate(d!)).toBe('2026-03-07')
    expect(parseIsoDate('7.3.2026')).toBeNull()
  })
})

describe('memory helpers', () => {
  it('builds the list filter', () => {
    expect(memoryListFilter('all', 'all')).toBeUndefined()
    expect(memoryListFilter('knowledge', 'all')).toEqual({ kind: 'knowledge' })
    expect(memoryListFilter('all', 'scoped')).toEqual({ scope: 'scoped' })
    expect(memoryListFilter('memory', 'global')).toEqual({ kind: 'memory', scope: 'global' })
  })
  it('labels link chips', () => {
    expect(memoryLinkText({ kind: 'person', label: 'דן', entityId: 'p1' })).toBe('👤 דן')
    expect(memoryLinkText({ kind: 'topic', label: 'dd', entityId: 'dd' })).toBe('#dd')
    expect(memoryLinkText({ kind: 'project', entityId: 'pr1' })).toBe('📁 pr1')
  })
  it('reads distiller evidence', () => {
    expect(evidenceLabel(JSON.stringify([{ label: 'פגישה עם דן', sourceDate: '2026-03-07' }]))).toBe('פגישה עם דן · 07/03')
    expect(evidenceLabel('not json')).toBeNull()
    expect(evidenceLabel('[]')).toBeNull()
    expect(evidenceLabel(null)).toBeNull()
  })
})

describe('isHttpUrl', () => {
  it('accepts http(s) only', () => {
    expect(isHttpUrl('https://www.themarker.com/rss')).toBe(true)
    expect(isHttpUrl(' http://example.com/feed.xml ')).toBe(true)
    expect(isHttpUrl('ftp://example.com/feed')).toBe(false)
    expect(isHttpUrl('themarker.com/rss')).toBe(false)
    expect(isHttpUrl('https://')).toBe(false)
  })
})
