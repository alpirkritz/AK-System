import { describe, expect, it } from 'vitest'
import { compactName, matchChannelToProject, nameMatchScore } from './slack-project-match'

const projects = [
  { id: 'p4', name: 'Algo 4' },
  { id: 'pcore', name: 'Algo Core' },
  { id: 'pdaz', name: 'DAZ Platform' },
  { id: 'pheb', name: 'מערכת דוחות' },
]

describe('compactName', () => {
  it('compares dashes, spaces and case as equal and keeps Hebrew letters', () => {
    expect(compactName('algo-4')).toBe(compactName('Algo 4'))
    expect(compactName('מערכת-דוחות')).toBe('מערכתדוחות')
  })
})

describe('nameMatchScore', () => {
  it('is 1 for the same name once punctuation is ignored', () => {
    expect(nameMatchScore('algo-4', 'Algo 4')).toBe(1)
  })
  it('scores a project name inside a longer channel name', () => {
    expect(nameMatchScore('algo-4-dev', 'Algo 4')).toBeGreaterThanOrEqual(0.6)
  })
  it('is 0 for unrelated names', () => {
    expect(nameMatchScore('random', 'Algo 4')).toBe(0)
  })
})

describe('matchChannelToProject', () => {
  it('suggests Algo 4 for #algo-4', () => {
    expect(matchChannelToProject('algo-4', projects)).toMatchObject({ projectId: 'p4', projectName: 'Algo 4', score: 1 })
  })
  it('matches Hebrew names', () => {
    expect(matchChannelToProject('מערכת-דוחות', projects)?.projectId).toBe('pheb')
  })
  it('suggests nothing when no project is close', () => {
    expect(matchChannelToProject('lunch', projects)).toBeNull()
  })
  it('skips a project the user already dismissed', () => {
    expect(matchChannelToProject('algo-4', projects, ['p4'])).toBeNull()
  })
  it('suggests nothing when two projects are equally close', () => {
    const twins = [{ id: 'a', name: 'Algo Alpha' }, { id: 'b', name: 'Algo Beta' }]
    expect(matchChannelToProject('algo', twins)).toBeNull()
  })
})
