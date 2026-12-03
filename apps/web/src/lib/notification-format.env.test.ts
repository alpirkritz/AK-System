import { describe, expect, it } from 'vitest'
import { parseEnvTitle, parseNotificationBody } from './notification-format'

describe('release environment in notifications', () => {
  it('splits the colored environment off a release title', () => {
    expect(parseEnvTitle('🔴 PROD · Release notes — Deploy 7')).toEqual({ label: 'PROD', color: '#ef4444', rest: 'Release notes — Deploy 7' })
    expect(parseEnvTitle('🟢 DEV · Release notes — x')?.color).toBe('#22c55e')
    expect(parseEnvTitle('Release notes — x')).toBeNull()
  })

  it('turns the environment line of the body into a banner block', () => {
    const blocks = parseNotificationBody('*🚀 Release notes — Deploy 7*\n🔴 *סביבה: PROD* 🔴\n📅 03/12/2026')
    expect(blocks[1]).toEqual({ kind: 'env', label: 'PROD', color: '#ef4444' })
  })
})
