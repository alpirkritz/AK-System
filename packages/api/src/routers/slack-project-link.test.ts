/**
 * docs/specs/slack-channel-project-link.md
 * A Slack channel belongs to at most one project; meeting prep reads what was written there.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { meetings, projects, slackChannels, slackMessages } from '@ak-system/database'
import { createTestCaller, getTestDb, resetDb } from '../test-utils'
import { meetingPrepBundle, formatMeetingPrepBundle } from '../services/meeting-prep-context'
import { slackPermalink } from '../services/slack-project-signals'

const NOW = new Date().toISOString()
const DAY = 86_400_000
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().split('T')[0]

async function seedChannels() {
  const db = getTestDb()
  await db.insert(projects).values([
    { id: 'p4', name: 'Algo 4', createdAt: NOW, updatedAt: NOW },
    { id: 'pdaz', name: 'DAZ Platform', createdAt: NOW, updatedAt: NOW },
  ])
  await db.insert(slackChannels).values([
    { id: 'c1', teamId: 'T', channelId: 'C1', name: 'algo-4', kind: 'channel', enabled: true, updatedAt: NOW },
    { id: 'c2', teamId: 'T', channelId: 'C2', name: 'random', kind: 'channel', enabled: true, updatedAt: NOW },
    { id: 'c3', teamId: 'T', channelId: 'D1', name: 'D1', kind: 'dm', enabled: true, updatedAt: NOW },
  ])
}

describe('slack.updateChannel project link', () => {
  beforeEach(resetDb)

  it('assigns, lists and clears a project', async () => {
    await seedChannels()
    const caller = await createTestCaller()
    const updated = await caller.slack.updateChannel({ channelId: 'C1', projectId: 'p4' })
    expect(updated?.projectId).toBe('p4')

    const listed = await caller.slack.listChannels()
    expect(listed.find((c) => c.channelId === 'C1')).toMatchObject({ projectId: 'p4', projectName: 'Algo 4' })
    expect(listed.find((c) => c.channelId === 'C2')).toMatchObject({ projectId: null, projectName: null })

    const cleared = await caller.slack.updateChannel({ channelId: 'C1', projectId: null })
    expect(cleared?.projectId).toBeNull()
  })

  it('leaves the project alone when the field is omitted', async () => {
    await seedChannels()
    const caller = await createTestCaller()
    await caller.slack.updateChannel({ channelId: 'C1', projectId: 'p4' })
    const after = await caller.slack.updateChannel({ channelId: 'C1', priority: 2 })
    expect(after?.projectId).toBe('p4')
  })

  it('rejects an unknown project and a DM', async () => {
    await seedChannels()
    const caller = await createTestCaller()
    await expect(caller.slack.updateChannel({ channelId: 'C1', projectId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(caller.slack.updateChannel({ channelId: 'D1', projectId: 'p4' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })
})

describe('slack.suggestChannelProjects', () => {
  beforeEach(resetDb)

  it('suggests by name for unassigned channels only, never writes, and respects dismissals', async () => {
    await seedChannels()
    const caller = await createTestCaller()

    const first = await caller.slack.suggestChannelProjects()
    expect(first).toEqual([expect.objectContaining({ channelId: 'C1', projectId: 'p4', projectName: 'Algo 4' })])
    const stored = await getTestDb().select().from(slackChannels)
    expect(stored.every((c) => c.projectId === null)).toBe(true)

    await caller.slack.dismissChannelProjectSuggestion({ channelId: 'C1', projectId: 'p4' })
    expect(await caller.slack.suggestChannelProjects()).toEqual([])

    await caller.slack.updateChannel({ channelId: 'C1', projectId: 'p4' })
    expect(await caller.slack.suggestChannelProjects()).toEqual([])
  })
})

describe('meeting prep reads the project Slack channels', () => {
  beforeEach(resetDb)

  const message = (id: string, channelId: string, text: string, at: number) => ({
    id, teamId: 'T', channelId, slackTs: `${Math.floor(at / 1000)}.000100`, userId: 'U1', userName: 'Ron Katz', text, ts: at, createdAt: NOW,
  })

  it('includes messages since the previous project meeting, with a permalink, and nothing from other channels', async () => {
    await seedChannels()
    const db = getTestDb()
    await db.update(slackChannels).set({ projectId: 'p4' }).where((await import('drizzle-orm')).eq(slackChannels.channelId, 'C1'))
    await db.insert(meetings).values([
      { id: 'next', title: 'Algo 4 sync', date: iso(0), time: '11:00', projectId: 'p4', createdAt: NOW, updatedAt: NOW },
      { id: 'prev', title: 'Algo 4 sync', date: iso(-7), time: '11:00', projectId: 'p4', createdAt: NOW, updatedAt: NOW },
    ])
    const recent = Date.now() - 2 * DAY
    await db.insert(slackMessages).values([
      message('m1', 'C1', 'We decided to cut the latency feature from 4.0', recent),
      message('m2', 'C1', 'before the last meeting', Date.now() - 10 * DAY),
      message('m3', 'C2', 'lunch anyone?', recent),
    ])

    const bundle = await meetingPrepBundle(db, { meetingId: 'next' })
    expect(bundle.projectSlack?.sinceLastMeeting).toBe(true)
    expect(bundle.projectSlack?.since).toBe(iso(-7))
    expect(bundle.projectSlack?.channels.map((c) => c.channelName)).toEqual(['algo-4'])
    const messages = bundle.projectSlack!.channels[0].messages
    expect(messages.map((m) => m.text)).toEqual(['We decided to cut the latency feature from 4.0'])
    expect(messages[0].permalink).toBe(slackPermalink('C1', `${Math.floor(recent / 1000)}.000100`))

    const text = formatMeetingPrepBundle(bundle)
    expect(text).toContain('#algo-4')
    expect(text).toContain('We decided to cut the latency feature from 4.0')
    expect(text).not.toContain('lunch anyone')
  })

  it('falls back to two weeks when the project has no earlier meeting', async () => {
    await seedChannels()
    const db = getTestDb()
    await db.update(slackChannels).set({ projectId: 'p4' }).where((await import('drizzle-orm')).eq(slackChannels.channelId, 'C1'))
    await db.insert(meetings).values({ id: 'next', title: 'Algo 4 kickoff', date: iso(0), projectId: 'p4', createdAt: NOW, updatedAt: NOW })
    await db.insert(slackMessages).values([
      message('m1', 'C1', 'ten days ago', Date.now() - 10 * DAY),
      message('m2', 'C1', 'twenty days ago', Date.now() - 20 * DAY),
    ])
    const bundle = await meetingPrepBundle(db, { meetingId: 'next' })
    expect(bundle.projectSlack?.sinceLastMeeting).toBe(false)
    expect(bundle.projectSlack?.channels[0].messages.map((m) => m.text)).toEqual(['ten days ago'])
  })

  it('leaves the section out when the meeting has no project or the channel is not linked', async () => {
    await seedChannels()
    const db = getTestDb()
    await db.insert(meetings).values([
      { id: 'noproj', title: 'Sync', date: iso(0), createdAt: NOW, updatedAt: NOW },
      { id: 'p4meeting', title: 'Algo 4 sync', date: iso(0), projectId: 'p4', createdAt: NOW, updatedAt: NOW },
    ])
    await db.insert(slackMessages).values(message('m1', 'C1', 'unlinked channel talk', Date.now() - DAY))
    expect((await meetingPrepBundle(db, { meetingId: 'noproj' })).projectSlack).toBeNull()
    const unlinked = await meetingPrepBundle(db, { meetingId: 'p4meeting' })
    expect(unlinked.projectSlack).toBeNull()
    expect(formatMeetingPrepBundle(unlinked)).not.toContain('Slack')
  })
})
