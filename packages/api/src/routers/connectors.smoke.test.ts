import { describe, it, expect } from 'vitest'
import { connectorsRouter } from './connectors'
import { appRouter } from '../index'

describe('connectors router', () => {
  it('exposes the expected procedures', () => {
    const procs = Object.keys((connectorsRouter as unknown as { _def: { record: Record<string, unknown> } })._def.record)
    for (const name of ['status', 'importState', 'refreshAll', 'syncCalendar', 'searchMail', 'listCalendar', 'prepareSendMail', 'confirmAction', 'pendingWrites', 'slackSearch']) {
      expect(procs).toContain(name)
    }
  })

  it('is registered on the app router', () => {
    const record = (appRouter as unknown as { _def: { record: Record<string, unknown> } })._def.record
    expect(record.connectors).toBeDefined()
  })
})
