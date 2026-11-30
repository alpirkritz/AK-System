import { describe, it, expect, beforeEach } from 'vitest'
import { getDb, connectorWriteActions } from '@ak-system/database'
import {
  stageAction,
  claimForConfirm,
  listPending,
  getAction,
  markDone,
  ACTION_TTL_MS,
} from './connector-write-actions'

beforeEach(async () => {
  await getDb().delete(connectorWriteActions)
})

describe('connector-write-actions', () => {
  it('stages a pending action and lists it', async () => {
    const { id } = await stageAction({ provider: 'outlook', kind: 'sendMail', summary: 'Send to a@x', payload: { to: 'a@x' } })
    const pending = await listPending()
    expect(pending.map((p) => p.id)).toContain(id)
    expect((await getAction(id))?.status).toBe('pending')
  })

  it('confirms once, returns the payload, and rejects a second confirm', async () => {
    const { id } = await stageAction({ provider: 'outlook', kind: 'createEvent', summary: 'x', payload: { subject: 'Sync' } })
    const claimed = await claimForConfirm(id)
    expect(claimed.kind).toBe('createEvent')
    expect((claimed.payload as { subject: string }).subject).toBe('Sync')
    await expect(claimForConfirm(id)).rejects.toMatchObject({ code: 'already_handled' })
  })

  it('rejects an expired action and marks it expired', async () => {
    const now = Date.now()
    const { id } = await stageAction({ provider: 'outlook', kind: 'sendMail', summary: 'x', payload: {} }, now - ACTION_TTL_MS - 1000)
    await expect(claimForConfirm(id, now)).rejects.toMatchObject({ code: 'expired' })
    expect((await getAction(id))?.status).toBe('expired')
  })

  it('listPending excludes expired actions and is oldest-first', async () => {
    const now = Date.now()
    await stageAction({ provider: 'outlook', kind: 'sendMail', summary: 'old', payload: {} }, now - ACTION_TTL_MS - 1000)
    const fresh = await stageAction({ provider: 'slack', kind: 'slackSend', summary: 'new', payload: {} }, now)
    const pending = await listPending(now)
    expect(pending.map((p) => p.id)).toEqual([fresh.id])
  })

  it('markDone sets a terminal status', async () => {
    const { id } = await stageAction({ provider: 'outlook', kind: 'sendMail', summary: 'x', payload: {} })
    await claimForConfirm(id)
    await markDone(id, true)
    expect((await getAction(id))?.status).toBe('done')
  })
})
