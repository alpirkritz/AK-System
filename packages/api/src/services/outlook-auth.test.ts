import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const store = vi.hoisted(() => ({
  getState: vi.fn(),
  saveState: vi.fn(),
  markRefresh: vi.fn(),
}))
vi.mock('./connector-store', () => store)

import { getValidOutlookBearer, ConnectorAuthError } from './outlook-auth'

const nowSec = () => Math.floor(Date.now() / 1000)

function stateWithBearer(expiresOn: number) {
  return {
    cookies: [],
    origins: [
      {
        origin: 'https://outlook.cloud.microsoft',
        localStorage: [
          {
            name: 'at',
            value: JSON.stringify({
              credentialType: 'AccessToken',
              target: 'https://outlook.office.com/Mail.ReadWrite https://outlook.office.com/Calendars.ReadWrite',
              secret: 'OLD-TOKEN',
              expiresOn: String(expiresOn),
              realm: 'tenant-1',
              clientId: 'cid',
            }),
          },
          { name: 'rt', value: JSON.stringify({ credentialType: 'RefreshToken', secret: 'RT', clientId: 'cid' }) },
        ],
      },
    ],
  }
}

beforeEach(() => {
  store.getState.mockReset()
  store.saveState.mockReset()
  store.markRefresh.mockReset()
})
afterEach(() => vi.unstubAllGlobals())

describe('outlook-auth', () => {
  it('returns the cached bearer when far from expiry (no network)', async () => {
    store.getState.mockResolvedValue(stateWithBearer(nowSec() + 10 * 3600))
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    expect(await getValidOutlookBearer()).toBe('OLD-TOKEN')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('silently refreshes when near expiry and persists the new token', async () => {
    store.getState.mockResolvedValue(stateWithBearer(nowSec() + 3600)) // 1h < 6h -> refresh
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ access_token: 'NEW-TOKEN', expires_in: 3600, refresh_token: 'RT2' }),
      })),
    )
    expect(await getValidOutlookBearer()).toBe('NEW-TOKEN')
    expect(store.saveState).toHaveBeenCalledOnce()
    const savedState = store.saveState.mock.calls[0][1]
    const at = JSON.parse(savedState.origins[0].localStorage[0].value)
    expect(at.secret).toBe('NEW-TOKEN')
    const rt = JSON.parse(savedState.origins[0].localStorage[1].value)
    expect(rt.secret).toBe('RT2')
  })

  it('falls back to the stale-but-usable bearer when refresh fails', async () => {
    store.getState.mockResolvedValue(stateWithBearer(nowSec() + 3600))
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 400, json: async () => ({}) })))
    expect(await getValidOutlookBearer()).toBe('OLD-TOKEN')
    expect(store.markRefresh).toHaveBeenCalledWith('outlook', false, expect.anything())
  })

  it('throws needs-login when refresh fails and the bearer is expired', async () => {
    store.getState.mockResolvedValue(stateWithBearer(nowSec() - 10))
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 400, json: async () => ({}) })))
    await expect(getValidOutlookBearer()).rejects.toMatchObject({ needsLogin: true })
  })

  it('throws needs-login when not connected', async () => {
    store.getState.mockResolvedValue(null)
    await expect(getValidOutlookBearer()).rejects.toBeInstanceOf(ConnectorAuthError)
  })
})
