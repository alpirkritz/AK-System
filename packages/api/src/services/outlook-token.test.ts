import { describe, it, expect } from 'vitest'
import { extractOutlookBearer, extractRefreshContext, secondsUntilExpiry } from './outlook-token'
import type { StorageState } from './connector-store'

function at(target: string, secret: string, expiresOn: number, realm = 'tenant-1', clientId = '9199bf20') {
  return JSON.stringify({ credentialType: 'AccessToken', target, secret, expiresOn: String(expiresOn), realm, clientId })
}

function sampleState(): StorageState {
  return {
    cookies: [],
    origins: [
      {
        origin: 'https://outlook.cloud.microsoft',
        localStorage: [
          { name: 'a', value: at('https://graph.microsoft.com/User.Read', 'GRAPH-TOKEN', 111) },
          {
            name: 'b',
            value: at(
              'https://outlook.office.com/Mail.ReadWrite https://outlook.office.com/Calendars.ReadWrite',
              'OUTLOOK-BEARER',
              2_000_000_000,
            ),
          },
          { name: 'c', value: JSON.stringify({ credentialType: 'RefreshToken', secret: 'RT-SECRET', clientId: '9199bf20' }) },
          { name: 'd', value: 'not-json' },
        ],
      },
    ],
  }
}

describe('outlook-token', () => {
  it('extracts the outlook.office.com bearer, not the graph token', () => {
    const b = extractOutlookBearer(sampleState())
    expect(b?.token).toBe('OUTLOOK-BEARER')
    expect(b?.expiresAt).toBe(2_000_000_000)
  })

  it('returns null when no outlook bearer is present', () => {
    expect(extractOutlookBearer({ cookies: [], origins: [] })).toBeNull()
  })

  it('extracts refresh context (refresh token + tenant + client)', () => {
    expect(extractRefreshContext(sampleState())).toEqual({
      refreshToken: 'RT-SECRET',
      tenantId: 'tenant-1',
      clientId: '9199bf20',
    })
  })

  it('returns null refresh context when no refresh token', () => {
    expect(extractRefreshContext({ cookies: [], origins: [] })).toBeNull()
  })

  it('computes seconds until expiry', () => {
    expect(secondsUntilExpiry({ token: 'x', expiresAt: 1000 }, 500_000)).toBe(500)
  })
})
