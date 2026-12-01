/** docs/specs/slack-ec2-sync-whatsapp-parity.md — Slack group insights + Slack in the person-card line. */
import { beforeEach, describe, expect, it } from 'vitest'
import { agentCache, chatMessages, slackChannels, slackMembers, slackMessages } from '@ak-system/database'
import { like } from 'drizzle-orm'
import { getTestDb, resetDb } from '../test-utils'
import { slackGroupInsight } from './slack-group-insights'
import { personRecommendation } from './person-context'

const NOW = Date.now()
const iso = new Date(NOW).toISOString()

beforeEach(async () => {
  await resetDb()
  const db = getTestDb()
  await db.delete(slackMessages)
  await db.delete(slackChannels)
  await db.delete(slackMembers)
  await db.delete(agentCache).where(like(agentCache.key, 'slack_insight:%'))
  await db.insert(slackMembers).values({ userId: 'USELF', teamId: 'E1', realName: 'Alpir', isSelf: 1, ignored: 0, updatedAt: iso })
  await db.insert(slackChannels).values({ id: 'sc_C1', teamId: 'E1', channelId: 'C1', name: 'launch-team', kind: 'channel', enabled: 1, updatedAt: iso })
  await db.insert(slackMessages).values([
    { id: 'm1', teamId: 'E1', channelId: 'C1', slackTs: '1.1', userId: 'UBOB', userName: 'Bob', text: 'release moved', ts: NOW - 3_600_000, deleted: false, createdAt: iso },
    { id: 'm2', teamId: 'E1', channelId: 'C1', slackTs: '1.2', userId: 'USELF', userName: 'Alpir', text: 'ok', ts: NOW - 1_800_000, deleted: false, createdAt: iso },
    { id: 'm3', teamId: 'E1', channelId: 'C1', slackTs: '1.3', userId: 'UBOB', userName: 'Bob', text: 'old', ts: NOW - 20 * 86_400_000, deleted: false, createdAt: iso },
  ])
})

describe('slackGroupInsight', () => {
  it('feeds the window\'s messages to the model as a Slack conversation and caches the answer', async () => {
    const calls: { name: string; n: number; platform?: string; senders: string[] }[] = []
    const generate = async (name: string, msgs: { senderName: string }[], _mode: string, _range?: string, platform?: string) => {
      calls.push({ name, n: msgs.length, platform, senders: msgs.map((m) => m.senderName) })
      return 'השחרור זז.'
    }
    const db = getTestDb()
    const r = await slackGroupInsight(db, { channelId: 'C1', window: '7d', mode: 'summary' }, { generate: generate as never, now: NOW })
    expect(calls).toEqual([{ name: '#launch-team', n: 2, platform: 'slack', senders: ['Bob', 'אני'] }])
    expect(r.text).toContain('📋 סיכום שיחה — #launch-team')
    expect(r.messageCount).toBe(2)
    const again = await slackGroupInsight(db, { channelId: 'C1', window: '7d', mode: 'summary' }, { generate: generate as never, now: NOW })
    expect(again.cached).toBe(true)
    expect(calls.length).toBe(1)
    const saved = await db.select().from(chatMessages).where(like(chatMessages.content, '%#launch-team%'))
    expect(saved.length).toBe(1)
  })

  it('rejects an unknown conversation', async () => {
    await expect(slackGroupInsight(getTestDb(), { channelId: 'NOPE', mode: 'topics' })).rejects.toThrow()
  })
})

describe('personRecommendation with Slack', () => {
  const base = { lastNotionMeetingDate: null, latestWhatsapp: null, whatsappSinceCount: 0, openLoopCount: 0, trend: 'stable' as const }

  it('starts from Slack when it is the only chat', () => {
    expect(personRecommendation({ ...base, latestSlack: { text: 'can you approve?', ts: 2 }, slackSinceCount: 1 })).toBe('אין פגישה מתועדת · התחל מהסלאק: "can you approve?"')
  })

  it('picks the newer of WhatsApp and Slack', () => {
    const wa = { id: 'w', channel: 'dm' as const, groupJid: '', groupName: null, senderName: 'x', fromMe: false, text: 'מה נשמע', ts: 5, pinned: false }
    expect(personRecommendation({ ...base, latestWhatsapp: wa, latestSlack: { text: 'older', ts: 1 } })).toContain('מהוואטסאפ')
    expect(personRecommendation({ ...base, latestWhatsapp: wa, latestSlack: { text: 'newer', ts: 9 } })).toContain('מהסלאק: "newer"')
  })

  it('says the meeting notes are stale when Slack moved on after the meeting', () => {
    const r = personRecommendation({ ...base, lastNotionMeetingDate: '2026-11-20', latestSlack: { text: 'update', ts: 9 }, slackSinceCount: 2 })
    expect(r).toContain('הסלאק חדש יותר מהפגישה ב-20.11')
  })

  it('does not quote chat in meeting prep', () => {
    expect(personRecommendation({ ...base, latestSlack: { text: 'secret', ts: 1 }, quoteChat: false })).toBe('אין פגישה מתועדת · השיחה האחרונה בסלאק')
  })
})
