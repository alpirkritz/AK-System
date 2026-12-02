import { describe, expect, it } from 'vitest'
import {
  buildMeetingUpdateInput,
  buildMeetingWriteInput,
  isSelfName,
  matchTaskAssigneeId,
  meetingFormFromRow,
  pendingActionItems,
} from './meeting-form'

describe('meeting update input', () => {
  const row = {
    id: 'm1',
    title: 'Weekly',
    date: '2026-09-23',
    time: '10:00',
    recurring: 'weekly',
    recurrenceDay: 'Wednesday',
    projectId: 'p1',
    typeId: 'mt1',
    notes: null,
    seriesId: 'ms1',
  }

  it('sends back every field the server would otherwise null', () => {
    const form = { ...meetingFormFromRow(row), title: ' Weekly sync ' }
    expect(buildMeetingUpdateInput('m1', form)).toEqual({
      id: 'm1',
      title: 'Weekly sync',
      date: '2026-09-23',
      time: '10:00',
      recurring: 'weekly',
      recurrenceDay: 'Wednesday',
      projectId: 'p1',
      typeId: 'mt1',
    })
  })

  it('never sends notes as null', () => {
    const empty = buildMeetingUpdateInput('m1', meetingFormFromRow(row))
    expect('notes' in empty).toBe(false)
    const blank = buildMeetingUpdateInput('m1', { ...meetingFormFromRow(row), notes: '   ' })
    expect('notes' in blank).toBe(false)
    const filled = buildMeetingUpdateInput('m1', { ...meetingFormFromRow(row), notes: 'אג׳נדה' })
    expect(filled.notes).toBe('אג׳נדה')
  })

  it('never sends peopleIds, so the server keeps the attendee links', () => {
    expect('peopleIds' in buildMeetingUpdateInput('m1', meetingFormFromRow(row))).toBe(false)
  })

  it('clears the weekday when the meeting stops recurring', () => {
    const input = buildMeetingWriteInput({ ...meetingFormFromRow(row), recurring: null })
    expect(input.recurring).toBeNull()
    expect(input.recurrenceDay).toBeNull()
  })

  it('maps empty pickers to null and defaults the time', () => {
    const input = buildMeetingWriteInput(meetingFormFromRow({ title: 'x', date: '2026-09-23', time: '' }))
    expect(input).toEqual({
      title: 'x',
      date: '2026-09-23',
      time: '09:00',
      recurring: null,
      recurrenceDay: null,
      projectId: null,
      typeId: null,
    })
  })
})

describe('action item assignee', () => {
  const self = { id: 'me', name: 'Alpir Kritzler' }
  const people = [self, { id: 'd', name: 'Dana Levi' }, { id: 'r', name: 'Rom Kritzler' }]

  it('recognises the owner by name, alias or decorated name', () => {
    expect(isSelfName('Alpir')).toBe(true)
    expect(isSelfName('אלפיר')).toBe(true)
    expect(isSelfName('Kritzler, Alpir (Dragontail)')).toBe(true)
    expect(isSelfName('Rom Kritzler')).toBe(false)
    expect(isSelfName('Owner Name', 'Owner Name')).toBe(true)
    expect(isSelfName('')).toBe(false)
  })

  it('assigns the owner’s items to his contact row', () => {
    expect(matchTaskAssigneeId('אלפיר', people, self)).toBe('me')
    expect(matchTaskAssigneeId('Alpir', people, null)).toBe('me')
  })

  it('matches other names exactly and leaves the rest unassigned', () => {
    expect(matchTaskAssigneeId('dana levi', people, self)).toBe('d')
    expect(matchTaskAssigneeId('Dana', people, self)).toBeNull()
    expect(matchTaskAssigneeId(undefined, people, self)).toBeNull()
    expect(matchTaskAssigneeId('  ', people, self)).toBeNull()
  })
})

describe('pendingActionItems', () => {
  it('keeps the original index and skips linked or dismissed items', () => {
    const items = [
      { content: 'a', taskId: 't1' },
      { content: 'b' },
      { content: 'c', dismissed: true },
      { content: 'd', taskId: null },
    ]
    expect(pendingActionItems(items).map((i) => [i.index, i.content])).toEqual([
      [1, 'b'],
      [3, 'd'],
    ])
  })
})
