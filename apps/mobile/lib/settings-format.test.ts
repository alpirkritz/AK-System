import { describe, expect, it } from 'vitest'
import {
  groupWorlds,
  normalizeTime,
  offsetsForTimes,
  parentOptions,
  parseDailyMax,
  parseScheduleTimes,
  sameOffsets,
  workspaceKindLabel,
} from './settings-format'

describe('settings format', () => {
  it('normalizes phone-typed times', () => {
    expect(normalizeTime('7:5')).toBe('07:05')
    expect(normalizeTime('0730')).toBe('07:30')
    expect(normalizeTime('730')).toBe('07:30')
    expect(normalizeTime('19')).toBe('19:00')
    expect(normalizeTime('07.30')).toBe('07:30')
    expect(normalizeTime('24:00')).toBeNull()
    expect(normalizeTime('12:60')).toBeNull()
    expect(normalizeTime('abc')).toBeNull()
    expect(normalizeTime('')).toBeNull()
  })

  it('parses a list of times and reports what it could not read', () => {
    expect(parseScheduleTimes('13:30, 07:00;07:00  x9')).toEqual({ times: ['07:00', '13:30'], invalid: ['x9'] })
    expect(parseScheduleTimes('  ')).toEqual({ times: [], invalid: [] })
  })

  it('keeps day offsets only for current times', () => {
    expect(offsetsForTimes(['07:00', '21:00'], { '21:00': 1, '05:00': 1 })).toEqual({ '07:00': 0, '21:00': 1 })
    expect(sameOffsets(['07:00', '21:00'], { '21:00': 1 }, { '07:00': 0, '21:00': 1 })).toBe(true)
    expect(sameOffsets(['21:00'], { '21:00': 1 }, {})).toBe(false)
  })

  it('accepts a daily max of 0–20 only', () => {
    expect(parseDailyMax('0')).toBe(0)
    expect(parseDailyMax(' 20 ')).toBe(20)
    expect(parseDailyMax('21')).toBeNull()
    expect(parseDailyMax('3.5')).toBeNull()
    expect(parseDailyMax('')).toBeNull()
  })

  const rows = [
    { id: 'w2', name: 'בית', parentId: null },
    { id: 'w1', name: 'DAZ', parentId: null },
    { id: 'c1', name: 'Sales', parentId: 'w1' },
    { id: 'orphan', name: 'יתום', parentId: 'gone' },
  ]

  it('groups workspaces under their world and keeps orphans visible', () => {
    const groups = groupWorlds(rows)
    expect(groups.map((g) => g.world.id).sort()).toEqual(['orphan', 'w1', 'w2'])
    expect(groups.find((g) => g.world.id === 'w1')?.children.map((c) => c.id)).toEqual(['c1'])
  })

  it('offers only other worlds as a parent, and none to a world with children', () => {
    expect(parentOptions(rows, 'c1').map((r) => r.id)).toEqual(['w2', 'w1'])
    expect(parentOptions(rows, 'w2').map((r) => r.id)).toEqual(['w1'])
    expect(parentOptions(rows, 'w1')).toEqual([])
  })

  it('labels workspace kinds', () => {
    expect(workspaceKindLabel('own_company')).toBe('חברה / סטארטאפ שלי')
    expect(workspaceKindLabel(null)).toBeNull()
  })
})
