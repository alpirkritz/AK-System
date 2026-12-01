/** docs/specs/slack-ec2-sync-whatsapp-parity.md — Slack via the EC2 web session. */
import { beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { people, personExternalIds, slackChannels, slackMembers, slackMessages, userSettings } from '@ak-system/database'
import { getTestDb, resetDb } from '../test-utils'
import { runSlackEc2Sync, type SlackSyncClient } from './slack-ec2-sync'
import { ingestSlackCache } from './slack-cache-ingest'
import { isBroadChannel, plainSlackText } from './slack-text'
import { nameSkeleton, transliterationMatch } from './slack-member-suggest'
import type { SlackHistoryMessage } from './slack-user-client'

const NOW_MS = Date.now()
const NOW = new Date(NOW_MS).toISOString()
const ts = (minutesAgo: number) => ((NOW_MS - minutesAgo * 60_000) / 1000).toFixed(6)

interface FakeWorld {
  conversations: { id: string; kind: 'ims' | 'mpims' | 'channels'; info: Record<string, unknown>; messages: SlackHistoryMessage[]; replies?: Record<string, SlackHistoryMessage[]> }[]
  users: Record<string, { real_name: string; email?: string; is_bot?: boolean }>
}

function fakeClient(world: FakeWorld, calls: string[] = []): SlackSyncClient {
  return {
    authTest: async () => {
      calls.push('auth.test')
      return { user_id: 'USELF', team_id: 'T1', enterprise_id: 'E1' }
    },
    counts: async () => {
      calls.push('client.counts')
      const latest = (c: FakeWorld['conversations'][number]) => c.messages.map((m) => m.ts).sort().at(-1)
      return {
        ims: world.conversations.filter((c) => c.kind === 'ims').map((c) => ({ id: c.id, latest: latest(c) })),
        mpims: world.conversations.filter((c) => c.kind === 'mpims').map((c) => ({ id: c.id, latest: latest(c) })),
        channels: world.conversations.filter((c) => c.kind === 'channels').map((c) => ({ id: c.id, latest: latest(c) })),
      }
    },
    info: async (id) => {
      calls.push(`info ${id}`)
      const c = world.conversations.find((x) => x.id === id)!
      return { id, ...c.info }
    },
    history: async (id, opts) => {
      calls.push(`history ${id}`)
      const c = world.conversations.find((x) => x.id === id)!
      return { messages: c.messages.filter((m) => !opts.oldest || parseFloat(m.ts) > parseFloat(opts.oldest)), has_more: false }
    },
    replies: async (id, parent) => {
      calls.push(`replies ${id} ${parent}`)
      const c = world.conversations.find((x) => x.id === id)!
      const parentMsg = c.messages.find((m) => m.ts === parent)!
      return { messages: [parentMsg, ...(c.replies?.[parent] ?? [])] }
    },
    user: async (id) => {
      calls.push(`users.info ${id}`)
      const u = world.users[id]
      if (!u) throw new Error('user_not_found')
      return { id, real_name: u.real_name, is_bot: u.is_bot, profile: { real_name: u.real_name, email: u.email } }
    },
  }
}

function world(): FakeWorld {
  return {
    users: {
      USELF: { real_name: 'Alpir Kritzler', email: 'alpir@corp.com' },
      UDANA: { real_name: 'Dana Levi', email: 'dana@corp.com' },
      UBOB: { real_name: 'Bob Stone', email: 'bob@corp.com' },
    },
    conversations: [
      {
        id: 'D1',
        kind: 'ims',
        info: { is_im: true, user: 'UDANA' },
        messages: [
          { type: 'message', user: 'UDANA', text: 'can you send the deck?', ts: ts(30) },
          { type: 'message', user: 'USELF', text: 'yes, tomorrow', ts: ts(20) },
        ],
      },
      {
        id: 'G1',
        kind: 'mpims',
        info: { is_mpim: true, name: 'mpdm-alpir--dana--bob-1', members: ['USELF', 'UDANA', 'UBOB'] },
        messages: [{ type: 'message', user: 'UBOB', text: 'sync at 3?', ts: ts(15) }],
      },
      {
        id: 'C1',
        kind: 'channels',
        info: { name: 'launch-team', is_general: false },
        messages: [
          { type: 'message', user: 'UBOB', text: 'release is <@UDANA> owned', ts: ts(40), reply_count: 1, latest_reply: ts(10) },
          { type: 'message', subtype: 'channel_join', user: 'UBOB', text: 'joined', ts: ts(39) },
          { type: 'message', bot_id: 'B1', text: 'deploy ok', ts: ts(38) },
        ],
        replies: { [ts(40)]: [{ type: 'message', user: 'UDANA', text: 'on it', ts: ts(10), thread_ts: ts(40) }] },
      },
      {
        id: 'C2',
        kind: 'channels',
        info: { name: 'yum-all-hands', is_general: true },
        messages: [{ type: 'message', user: 'UBOB', text: 'company news', ts: ts(5) }],
      },
    ],
  }
}

beforeEach(async () => {
  await resetDb()
  const db = getTestDb()
  await db.delete(slackMessages)
  await db.delete(slackChannels)
  await db.delete(slackMembers)
  await db.update(userSettings).set({ slackWatchDefaultsAt: null, slackSyncLastResult: null })
  await db.insert(people).values({ id: 'p_dana', name: 'Dana Levi', email: 'dana@corp.com', status: 'confirmed', source: 'manual', createdAt: NOW })
})

describe('runSlackEc2Sync', () => {
  it('registers DMs, group DMs and channels, watches all but org-wide ones, and stores real speech only', async () => {
    const db = getTestDb()
    const r = await runSlackEc2Sync(db, { client: fakeClient(world()), now: NOW_MS })

    expect(r.conversations).toBe(4)
    expect(r.newConversations).toBe(4)
    const chans = await db.select().from(slackChannels)
    const by = Object.fromEntries(chans.map((c) => [c.channelId, c]))
    expect(by.D1).toMatchObject({ kind: 'dm', name: 'Dana Levi' })
    expect(by.G1).toMatchObject({ kind: 'group_dm', name: 'Dana Levi, Bob Stone' })
    expect(JSON.parse(by.G1!.memberIds!)).toEqual(['UDANA', 'UBOB'])
    expect(!!by.C1!.enabled).toBe(true)
    expect(!!by.C2!.enabled).toBe(false) // is_general → not watched

    const msgs = await db.select().from(slackMessages)
    // D1 ×2, G1 ×1, C1 parent + thread reply; no join, no bot, nothing from unwatched C2.
    expect(msgs.map((m) => m.channelId).sort()).toEqual(['C1', 'C1', 'D1', 'D1', 'G1'])
    const parent = msgs.find((m) => m.channelId === 'C1' && !m.threadTs)!
    expect(parent.text).toBe('release is @Dana Levi owned')
    expect(r.watchDefaultsApplied).toBe(true)
  })

  it('links members to People by work email and marks the owner', async () => {
    const db = getTestDb()
    const r = await runSlackEc2Sync(db, { client: fakeClient(world()), now: NOW_MS })
    expect(r.linked).toBe(1)
    const [link] = await db.select().from(personExternalIds).where(eq(personExternalIds.externalId, 'UDANA'))
    expect(link).toMatchObject({ personId: 'p_dana', provider: 'slack', accountKey: 'E1' })
    const [self] = await db.select().from(slackMembers).where(eq(slackMembers.userId, 'USELF'))
    expect(!!self!.isSelf).toBe(true)
  })

  it('is incremental: a second run with nothing new stores nothing and skips quiet conversations', async () => {
    const db = getTestDb()
    const w = world()
    await runSlackEc2Sync(db, { client: fakeClient(w), now: NOW_MS })
    // Push conversations' latest out of the lookback window so only the cursor decides.
    const later = NOW_MS + 10 * 86_400_000
    const calls: string[] = []
    const r2 = await runSlackEc2Sync(db, { client: fakeClient(w, calls), now: later })
    expect(r2.stored).toBe(0)
    expect(r2.newConversations).toBe(0)
    expect(calls.filter((c) => c.startsWith('history'))).toEqual([])
    expect(calls.filter((c) => c.startsWith('info'))).toEqual([])
  })

  it('keeps the user toggle after the one-shot watch pass', async () => {
    const db = getTestDb()
    await runSlackEc2Sync(db, { client: fakeClient(world()), now: NOW_MS })
    await db.update(slackChannels).set({ enabled: 0 }).where(eq(slackChannels.channelId, 'C1'))
    await runSlackEc2Sync(db, { client: fakeClient(world()), now: NOW_MS + 60_000 })
    const [c1] = await db.select().from(slackChannels).where(eq(slackChannels.channelId, 'C1'))
    expect(!!c1!.enabled).toBe(false)
  })

  it('the one-shot pass turns on existing channels the old rule left off', async () => {
    const db = getTestDb()
    await db.insert(slackChannels).values({ id: 'sc_C1', teamId: 'E1', channelId: 'C1', name: 'launch-team', kind: 'channel', enabled: 0, updatedAt: NOW })
    await runSlackEc2Sync(db, { client: fakeClient(world()), now: NOW_MS })
    const [c1] = await db.select().from(slackChannels).where(eq(slackChannels.channelId, 'C1'))
    expect(!!c1!.enabled).toBe(true)
  })

  it('stops at the call budget without advancing cursors it did not finish', async () => {
    const db = getTestDb()
    const r = await runSlackEc2Sync(db, { client: fakeClient(world()), now: NOW_MS, budget: 3 })
    expect(r.capped).toBe(true)
    const r2 = await runSlackEc2Sync(db, { client: fakeClient(world()), now: NOW_MS })
    expect(r2.capped).toBe(false)
    const msgs = await db.select().from(slackMessages)
    expect(msgs.length).toBe(5)
  })

  it('shares rows with the Mac cache bridge without duplicates', async () => {
    const db = getTestDb()
    await ingestSlackCache(
      db,
      {
        teamId: 'E1',
        selfUserId: 'USELF',
        members: [{ userId: 'UDANA', realName: 'Dana Levi', displayName: null, email: 'dana@corp.com', title: null, isSelf: false }],
        conversations: [{ channelId: 'D1', kind: 'dm', name: 'Dana Levi', isPrivate: true, memberIds: ['UDANA'], memberNames: ['Dana Levi'] }],
        messages: [{ channelId: 'D1', slackTs: ts(30), userId: 'UDANA', text: 'can you send the deck?', threadTs: null }],
      },
      { scan: false },
    )
    await runSlackEc2Sync(db, { client: fakeClient(world()), now: NOW_MS })
    const d1 = await db.select().from(slackMessages).where(eq(slackMessages.channelId, 'D1'))
    expect(d1.length).toBe(2)
  })
})

describe('slack text helpers', () => {
  it('flags broad org-wide channels', () => {
    expect(isBroadChannel('general')).toBe(true)
    expect(isBroadChannel('announcements-il')).toBe(true)
    expect(isBroadChannel('all-yum')).toBe(true)
    expect(isBroadChannel('anything', true)).toBe(true)
    expect(isBroadChannel('launch-team')).toBe(false)
    expect(isBroadChannel('ops-alerts')).toBe(false)
  })

  it('turns Slack markup into readable text', () => {
    expect(plainSlackText('hi <@U1> see <https://x.io|doc> in <#C1|ops> &amp; more', () => 'Dana')).toBe('hi @Dana see doc in #ops & more')
  })
})

describe('member suggestions', () => {
  it('matches a Latin Slack name to a Hebrew contact by sound', () => {
    expect(transliterationMatch('David Kotin', 'דוד קוטין')).toBe(true)
    expect(transliterationMatch('Shira Cohen', 'שירה כהן')).toBe(true)
    expect(transliterationMatch('Tzachi Levi', 'צחי לוי')).toBe(true)
  })

  it('does not match on a first name alone when both have a surname', () => {
    expect(transliterationMatch('David Kotin', 'דוד לוי')).toBe(false)
    expect(transliterationMatch('Dana Levi', 'Bob Stone')).toBe(false)
  })

  it('reads vav both as v and as a vowel, and drops a final he', () => {
    expect(transliterationMatch('Levi', 'לוי')).toBe(true)
    expect(transliterationMatch('Yossi', 'יוסי')).toBe(true)
    expect(transliterationMatch('Avi Ben', 'אבי בן')).toBe(true)
    expect(transliterationMatch('Sarah', 'שרה')).toBe(true)
    expect(nameSkeleton('Cohen')).toBe(nameSkeleton('כהן'))
  })
})
