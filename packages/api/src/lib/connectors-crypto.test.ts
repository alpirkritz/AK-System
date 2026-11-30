import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { randomBytes } from 'crypto'
import { encryptState, decryptState, isConnectorCryptoConfigured } from './connectors-crypto'

describe('connectors-crypto', () => {
  beforeEach(() => {
    process.env.WORK_CONNECTORS_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  })
  afterEach(() => {
    delete process.env.WORK_CONNECTORS_ENCRYPTION_KEY
  })

  it('round-trips a storage_state-like object and never leaks the secret', () => {
    const state = {
      cookies: [{ name: 'd', value: 'xoxd-super-secret', domain: '.slack.com' }],
      origins: [{ origin: 'https://outlook.cloud.microsoft', localStorage: [{ name: 'k', value: 'tok' }] }],
    }
    const { encrypted, iv } = encryptState(state)
    expect(encrypted).not.toContain('xoxd-super-secret')
    expect(decryptState(encrypted, iv)).toEqual(state)
  })

  it('fails to decrypt when the auth tag is tampered', () => {
    const { encrypted, iv } = encryptState({ a: 1 })
    const bad = Buffer.from(encrypted, 'base64')
    bad[bad.length - 1] ^= 0xff
    expect(() => decryptState(bad.toString('base64'), iv)).toThrow()
  })

  it('reports configured only with a 32-byte key', () => {
    expect(isConnectorCryptoConfigured()).toBe(true)
    process.env.WORK_CONNECTORS_ENCRYPTION_KEY = Buffer.from('short').toString('base64')
    expect(isConnectorCryptoConfigured()).toBe(false)
  })

  it('throws a clear error when the key is missing', () => {
    delete process.env.WORK_CONNECTORS_ENCRYPTION_KEY
    expect(() => encryptState({ a: 1 })).toThrow(/WORK_CONNECTORS_ENCRYPTION_KEY/)
  })
})
