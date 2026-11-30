import { describe, it, expect, vi, beforeEach } from 'vitest'

const store = vi.hoisted(() => ({
  getConnection: vi.fn(),
  setStatus: vi.fn(),
}))
const auth = vi.hoisted(() => ({
  getValidOutlookBearer: vi.fn(),
  refreshOutlookNow: vi.fn(),
}))
const slackApi = vi.hoisted(() => ({ withSlack: vi.fn() }))
const slackClient = vi.hoisted(() => ({ authTest: vi.fn() }))

vi.mock('./connector-store', () => store)
vi.mock('./outlook-auth', () => auth)
vi.mock('./slack-api', () => slackApi)
vi.mock('./slack-user-client', () => slackClient)

import { refreshOutlookConnector, refreshSlackConnector, refreshAllConnectors, connectorsNeedingLogin } from './connector-refresh'

beforeEach(() => {
  Object.values(store).forEach((f) => f.mockReset())
  Object.values(auth).forEach((f) => f.mockReset())
  slackApi.withSlack.mockReset()
  slackClient.authTest.mockReset()
  store.getConnection.mockResolvedValue({ id: 'c1' })
})

describe('connector-refresh', () => {
  it('outlook: silent refresh keeps it connected', async () => {
    auth.refreshOutlookNow.mockResolvedValue({ token: 'NEW', expiresAt: 0 })
    expect(await refreshOutlookConnector()).toMatchObject({ provider: 'outlook', ok: true, status: 'connected' })
  })

  it('outlook: refresh null but cached bearer still valid → connected', async () => {
    auth.refreshOutlookNow.mockResolvedValue(null)
    auth.getValidOutlookBearer.mockResolvedValue('CACHED')
    expect(await refreshOutlookConnector()).toMatchObject({ ok: true, status: 'connected' })
  })

  it('outlook: dead session → needs_login + status set', async () => {
    auth.refreshOutlookNow.mockResolvedValue(null)
    auth.getValidOutlookBearer.mockRejectedValue(new Error('expired'))
    const r = await refreshOutlookConnector()
    expect(r).toMatchObject({ ok: false, status: 'needs_login' })
    expect(store.setStatus).toHaveBeenCalledWith('outlook', 'needs_login', 'expired')
  })

  it('outlook: missing connection reported', async () => {
    store.getConnection.mockResolvedValue(null)
    expect(await refreshOutlookConnector()).toMatchObject({ status: 'missing', ok: false })
  })

  it('slack: heartbeat ok → connected', async () => {
    slackApi.withSlack.mockImplementation((fn: (c: unknown) => unknown) => fn({}))
    slackClient.authTest.mockResolvedValue({ user: 'alpir' })
    expect(await refreshSlackConnector()).toMatchObject({ ok: true, status: 'connected' })
  })

  it('slack: heartbeat failure → needs_login', async () => {
    slackApi.withSlack.mockRejectedValue(new Error('not_authed'))
    expect(await refreshSlackConnector()).toMatchObject({ ok: false, status: 'needs_login' })
  })

  it('aggregates and lists providers needing login', async () => {
    auth.refreshOutlookNow.mockResolvedValue(null)
    auth.getValidOutlookBearer.mockRejectedValue(new Error('expired'))
    slackApi.withSlack.mockImplementation((fn: (c: unknown) => unknown) => fn({}))
    slackClient.authTest.mockResolvedValue({ user: 'a' })
    const results = await refreshAllConnectors()
    expect(connectorsNeedingLogin(results)).toEqual(['outlook'])
  })
})
