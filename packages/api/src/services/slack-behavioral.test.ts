import { beforeEach, describe, expect, it } from 'vitest'
import { personExternalIds, people, userSettings, slackChannels, slackDigestTags, slackMembers, slackMessages } from '@ak-system/database'
import { getTestDb, resetDb } from '../test-utils'
import { tagSlackDigests } from './slack-behavioral'
import { runBehavioralDetectors } from './behavioral-detectors'
import { getSlackCronStatus, runSlackCron, setSlackCronEnabled } from './slack-cron'

const NOW = new Date()
const ISO = NOW.toISOString()

function dayAgo(n: number, hour = 10) {
  const d = new Date(NOW)
  d.setDate(d.getDate() - n)
  d.setHours(hour, 0, 0, 0)
  return d.getTime()
}

async function seedDm(day: number, opts: { count?: number; owner?: boolean; channel?: string } = {}) {
  const db = getTestDb()
  const channelId = opts.channel ?? 'D1'
  const long = 'הודעה ארוכה מספיק כדי לעבור את הסף של התווים '.repeat(3)
  for (let i = 0; i < (opts.count ?? 8); i++) {
    const mine = opts.owner !== false && i % 2 === 0
    await db.insert(slackMessages).values({
      id: `sm_${channelId}_${day}_${i}`,
      teamId: 'T1',
      channelId,
      slackTs: `${dayAgo(day) / 1000 + i}.000100`,
      userId: mine ? 'U_ME' : 'U_SHANI',
      userName: mine ? 'Alpir' : 'Shani',
      text: long,
      ts: dayAgo(day) + i * 60_000,
      createdAt: ISO,
    })
  }
}

describe('Slack digests', () => {
  beforeEach(async () => {
    await resetDb()
    const db = getTestDb()
    await db.delete(slackMessages)
    await db.delete(slackChannels)
    await db.delete(slackMembers)
    await db.delete(slackDigestTags)
    await db.insert(people).values({ id: 'p1', name: 'שני', status: 'confirmed', source: 'manual', createdAt: ISO })
    await db.insert(personExternalIds).values({ id: 'x1', personId: 'p1', provider: 'slack', accountKey: 'T1', externalId: 'U_SHANI', createdAt: ISO, updatedAt: ISO } as never)
    await db.insert(slackMembers).values({ userId: 'U_ME', teamId: 'T1', isSelf: true, updatedAt: ISO } as never)
    await db.insert(slackChannels).values({ id: 'c1', teamId: 'T1', channelId: 'D1', name: 'Shani', enabled: true, kind: 'dm', memberIds: JSON.stringify(['U_ME', 'U_SHANI']), updatedAt: ISO })
  })

  const tagger = async () => ({ improveTags: ['no_closure'], personTags: [] })

  it('tags a completed day once, attributes the DM to its counterpart, and skips today', async () => {
    await seedDm(1)
    await seedDm(0)
    const r = await tagSlackDigests(getTestDb(), { now: NOW, tagger })
    expect(r.tagged).toBe(1)
    const rows = await getTestDb().select().from(slackDigestTags)
    expect(rows).toHaveLength(1)
    expect(rows[0].personId).toBe('p1')
    expect((await tagSlackDigests(getTestDb(), { now: NOW, tagger })).tagged).toBe(0)
  })

  it('skips days where the owner never wrote, and days that are too short', async () => {
    await seedDm(2, { owner: false })
    await seedDm(3, { count: 3 })
    const r = await tagSlackDigests(getTestDb(), { now: NOW, tagger })
    expect(r).toMatchObject({ tagged: 0, skipped: 2 })
  })

  it('ignores messages older than 30 days', async () => {
    await seedDm(40)
    expect((await tagSlackDigests(getTestDb(), { now: NOW, tagger })).tagged).toBe(0)
  })

  it('leaves a day untagged when the tagger fails', async () => {
    await seedDm(1)
    const r = await tagSlackDigests(getTestDb(), { now: NOW, tagger: async () => { throw new Error('boom') } })
    expect(r.tagged).toBe(0)
    expect(await getTestDb().select().from(slackDigestTags)).toHaveLength(0)
  })

  it('digests feed the detectors: three DM days with the same pattern flag the person', async () => {
    for (const d of [1, 2, 3]) await seedDm(d)
    await tagSlackDigests(getTestDb(), { now: NOW, tagger })
    const out = await runBehavioralDetectors(getTestDb(), NOW)
    const hit = out.find((x) => x.kind === 'recurring_self_pattern')
    expect(hit?.personId).toBe('p1')
    expect(hit?.sources.some((s) => s.label.startsWith('Slack'))).toBe(true)
  })
})

describe('Slack cron control', () => {
  beforeEach(async () => {
    await resetDb()
    await getTestDb().delete(userSettings)
  })

  it('defaults on, toggles, and records the last run', async () => {
    const db = getTestDb()
    expect((await getSlackCronStatus(db)).enabled).toBe(true)
    await setSlackCronEnabled(db, false)
    expect((await getSlackCronStatus(db)).enabled).toBe(false)
    const { result } = await runSlackCron(db, {
      scan: async () => ({ channels: 2, commitments: 1, proposed: [] }),
      tag: async () => ({ tagged: 3, skipped: 0, capLeft: 90 }),
    })
    expect(result.errors).toEqual([])
    const status = await getSlackCronStatus(db)
    expect(status.lastRunAt).toBeTruthy()
    expect(status.lastResult?.digests?.tagged).toBe(3)
    await setSlackCronEnabled(db, true)
  })

  it('a failed scan does not block tagging and is reported', async () => {
    const { result, scan } = await runSlackCron(getTestDb(), {
      scan: async () => { throw new Error('slack down') },
      tag: async () => ({ tagged: 1, skipped: 0, capLeft: 99 }),
    })
    expect(scan).toBeNull()
    expect(result.digests?.tagged).toBe(1)
    expect(result.errors[0]).toContain('slack down')
  })
})
