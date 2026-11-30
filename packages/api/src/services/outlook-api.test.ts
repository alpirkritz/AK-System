import { describe, it, expect, vi, beforeEach } from 'vitest'

const auth = vi.hoisted(() => ({
  getValidOutlookBearer: vi.fn(),
  refreshOutlookNow: vi.fn(),
}))
vi.mock('./outlook-auth', () => auth)

import { withOutlook } from './outlook-api'
import { OutlookApiError } from './outlook-client'

beforeEach(() => {
  auth.getValidOutlookBearer.mockReset()
  auth.refreshOutlookNow.mockReset()
})

describe('withOutlook', () => {
  it('runs with the current bearer on success', async () => {
    auth.getValidOutlookBearer.mockResolvedValue('T1')
    expect(await withOutlook(async (t) => `ok:${t}`)).toBe('ok:T1')
    expect(auth.refreshOutlookNow).not.toHaveBeenCalled()
  })

  it('refreshes once and retries on 401', async () => {
    auth.getValidOutlookBearer.mockResolvedValue('T1')
    auth.refreshOutlookNow.mockResolvedValue({ token: 'T2', expiresAt: 0 })
    let calls = 0
    const r = await withOutlook(async (t) => {
      calls++
      if (t === 'T1') throw new OutlookApiError(401, 'unauthorized')
      return `ok:${t}`
    })
    expect(r).toBe('ok:T2')
    expect(calls).toBe(2)
  })

  it('does not refresh on a non-401 error', async () => {
    auth.getValidOutlookBearer.mockResolvedValue('T1')
    await expect(
      withOutlook(async () => {
        throw new OutlookApiError(500, 'server')
      }),
    ).rejects.toBeInstanceOf(OutlookApiError)
    expect(auth.refreshOutlookNow).not.toHaveBeenCalled()
  })

  it('propagates the 401 when refresh yields nothing', async () => {
    auth.getValidOutlookBearer.mockResolvedValue('T1')
    auth.refreshOutlookNow.mockResolvedValue(null)
    await expect(
      withOutlook(async () => {
        throw new OutlookApiError(401, 'unauthorized')
      }),
    ).rejects.toBeInstanceOf(OutlookApiError)
  })
})
