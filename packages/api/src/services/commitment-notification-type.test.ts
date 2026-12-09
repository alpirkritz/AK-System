import { describe, it, expect } from 'vitest'
import { NOTIFICATION_TYPES } from './notification-preferences'

describe('notification catalog: env split + commitments', () => {
  it('has a push-only, push-off-by-default commitments type', () => {
    const t = NOTIFICATION_TYPES.find((x) => x.id === 'commitment_proposed')
    expect(t?.availableChannels).toEqual(['push'])
    expect(t?.defaultChannels?.push).toBe(false)
  })

  it('release notes dev defaults to WhatsApp on and app push off; prod keeps its id', () => {
    const dev = NOTIFICATION_TYPES.find((x) => x.id === 'notion_release_notes_dev')
    expect(dev?.defaultChannels).toMatchObject({ whatsapp: true, push: false })
    expect(NOTIFICATION_TYPES.some((x) => x.id === 'notion_release_notes')).toBe(true)
  })
})
