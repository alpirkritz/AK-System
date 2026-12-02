/** docs/specs/slack-ec2-sync-whatsapp-parity.md — the separate Slack daily digest. */
import { beforeEach, describe, expect, it } from 'vitest'
import { slackChannels, slackMembers, slackMessages, userSettings } from '@ak-system/database'
import { getTestDb, resetDb } from '../test-utils'
import { countTodoBullets, runSlackDailyDigest, SLACK_DIGEST_TITLE } from './slack-daily-digest'

const NOW = new Date()
const iso = NOW.toISOString()

beforeEach(async () => {
  await resetDb()
  const db = getTestDb()
  await db.delete(slackMessages)
  await db.delete(slackChannels)
  await db.delete(slackMembers)
  await db.update(userSettings).set({ slackSyncLastResult: null })
  await db.insert(slackMembers).values({ userId: 'USELF', teamId: 'E1', realName: 'Alpir', isSelf: 1, ignored: 0, updatedAt: iso })
  await db.insert(slackChannels).values([
    { id: 'sc_C1', teamId: 'E1', channelId: 'C1', name: 'launch-team', kind: 'channel', enabled: 1, priority: 2, updatedAt: iso },
    { id: 'sc_D1', teamId: 'E1', channelId: 'D1', name: 'Dana Levi', kind: 'dm', enabled: 1, updatedAt: iso },
    { id: 'sc_C2', teamId: 'E1', channelId: 'C2', name: 'general', kind: 'channel', enabled: 0, updatedAt: iso },
  ])
})

let seq = 0
function msg(id: string, channelId: string, userId: string, userName: string, text: string) {
  const ts = NOW.getTime() - 60_000 + ++seq * 1000
  return { id, teamId: 'E1', channelId, slackTs: (ts / 1000).toFixed(6), userId, userName, text, ts, deleted: false, createdAt: iso }
}

describe('runSlackDailyDigest', () => {
  it('stays silent on a quiet day when the sync is healthy', async () => {
    const r = await runSlackDailyDigest(getTestDb(), { now: NOW, deliver: false, generate: async () => ({ actions: [], narrative: 'x' }) })
    expect(r.skipped).toBe('quiet')
  })

  it('summarizes only watched conversations, labelled by kind, under the Slack title', async () => {
    const db = getTestDb()
    await db.insert(slackMessages).values([
      msg('m1', 'C1', 'UBOB', 'Bob', 'release moved to Thursday'),
      msg('m2', 'D1', 'UDANA', 'Dana Levi', 'can you approve the budget?'),
      msg('m3', 'D1', 'USELF', 'Alpir', 'looking'),
      msg('m4', 'C2', 'UBOB', 'Bob', 'company news'),
    ])
    let seen: { name: string; label: string; messages: { senderName: string }[] }[] = []
    let contract: string | undefined
    const r = await runSlackDailyDigest(db, {
      now: NOW,
      deliver: false,
      generate: async (groups, prompt, options) => {
        seen = groups
        contract = options?.contract
        return {
          actions: [],
          passthrough: true,
          narrative: '*📌 לטפל*\n• לאשר תקציב לדנה — Dana Levi\n\n*💬 מה קרה*\n*#launch-team*\n• 🚀 השחרור זז לחמישי',
        }
      },
    })
    expect(seen.map((g) => g.name).sort()).toEqual(['#launch-team', 'Dana Levi'])
    expect(seen.find((g) => g.name === 'Dana Levi')!.label).toBe('הודעות פרטיות')
    expect(seen.find((g) => g.name === 'Dana Levi')!.messages.map((m) => m.senderName)).toContain('אלפיר')
    expect(r.text.startsWith(SLACK_DIGEST_TITLE)).toBe(true)
    expect(r.text).toContain('לאשר תקציב לדנה')
    expect(r.actionCount).toBe(1)
    // The structured layout comes from the prompt, so the model must not be forced into the JSON story.
    expect(contract).toBe('freeform')
    // Sections and bullets stay on their own lines (not flattened into a paragraph).
    expect(r.text).toContain('*📌 לטפל*\n• לאשר תקציב לדנה')
    expect(r.text).toContain('\n\n*💬 מה קרה*\n*#launch-team*\n• 🚀')
  })

  it('counts only the bullets under the to-do heading', () => {
    expect(countTodoBullets('*📌 לטפל*\n• a\n• b\n\n*💬 מה קרה*\n*#x*\n• c')).toBe(2)
    expect(countTodoBullets('*💬 מה קרה*\n*#x*\n• c')).toBe(0)
    expect(countTodoBullets('## 📌 לטפל\n- a')).toBe(1)
  })

  it('warns instead of staying silent when the last sync failed', async () => {
    const db = getTestDb()
    await db.update(userSettings).set({ slackSyncLastResult: JSON.stringify({ error: 'invalid_auth' }) })
    const r = await runSlackDailyDigest(db, { now: NOW, deliver: false })
    expect(r.skipped).toBeUndefined()
    expect(r.text).toContain('invalid_auth')
  })
})
