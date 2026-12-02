import { describe, expect, it } from 'vitest'
import { inMeetingWorld } from './workspace-scope'

describe('inMeetingWorld', () => {
  it('drops another world even when explicitly linked', () => {
    expect(inMeetingWorld('daz', 'dragontail', true)).toBe(false)
  })
  it('keeps the same world', () => {
    expect(inMeetingWorld('dragontail', 'dragontail', false)).toBe(true)
  })
  it('drops an unassigned item matched only by topic words', () => {
    expect(inMeetingWorld(null, 'dragontail', false)).toBe(false)
  })
  it('keeps an unassigned item that is explicitly linked', () => {
    expect(inMeetingWorld(null, 'dragontail', true)).toBe(true)
  })
  it('does not filter when the meeting world is unknown', () => {
    expect(inMeetingWorld('daz', null, false)).toBe(true)
  })
})
