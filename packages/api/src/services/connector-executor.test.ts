import { describe, it, expect, vi, beforeEach } from 'vitest'

const ow = vi.hoisted(() => ({
  sendMail: vi.fn(async () => undefined),
  replyMail: vi.fn(async () => undefined),
  forwardMail: vi.fn(async () => undefined),
  createEvent: vi.fn(async () => ({ Id: 'e1' })),
  updateEvent: vi.fn(async () => ({ Id: 'e1' })),
  cancelEvent: vi.fn(async () => undefined),
  respondInvite: vi.fn(async () => undefined),
}))
const slack = vi.hoisted(() => ({ postMessage: vi.fn(async () => ({ ts: '1', channel: 'C' })) }))
vi.mock('./outlook-write', () => ow)
vi.mock('./slack-user-client', () => slack)
vi.mock('./outlook-api', () => ({ withOutlook: (fn: (t: string) => unknown) => fn('T') }))
vi.mock('./slack-api', () => ({ withSlack: (fn: (c: unknown) => unknown) => fn({ token: 'x', dCookie: 'y' }) }))

import { executeConfirmed } from './connector-executor'

beforeEach(() => {
  Object.values(ow).forEach((f) => f.mockClear())
  slack.postMessage.mockClear()
})

describe('executeConfirmed', () => {
  it('routes sendMail to outlook-write with the bearer', async () => {
    await executeConfirmed({ provider: 'outlook', kind: 'sendMail', payload: { to: [{ address: 'a' }], subject: 's', content: 'c' } })
    expect(ow.sendMail).toHaveBeenCalledWith('T', { to: [{ address: 'a' }], subject: 's', content: 'c' })
  })

  it('routes replyMail with the message id', async () => {
    await executeConfirmed({ provider: 'outlook', kind: 'replyMail', payload: { id: 'M1', comment: 'ok' } })
    expect(ow.replyMail).toHaveBeenCalledWith('T', 'M1', { id: 'M1', comment: 'ok' })
  })

  it('routes createEvent', async () => {
    await executeConfirmed({ provider: 'outlook', kind: 'createEvent', payload: { subject: 'Sync', start: 'a', end: 'b' } })
    expect(ow.createEvent).toHaveBeenCalledOnce()
  })

  it('routes respondInvite with the response', async () => {
    await executeConfirmed({ provider: 'outlook', kind: 'respondInvite', payload: { id: 'E1', response: 'accept' } })
    expect(ow.respondInvite).toHaveBeenCalledWith('T', 'E1', 'accept', { id: 'E1', response: 'accept' })
  })

  it('routes slackSend to postMessage with creds', async () => {
    await executeConfirmed({ provider: 'slack', kind: 'slackSend', payload: { channel: 'C', text: 'hi' } })
    expect(slack.postMessage).toHaveBeenCalledWith({ token: 'x', dCookie: 'y' }, { channel: 'C', text: 'hi' })
  })
})
