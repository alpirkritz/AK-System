import { getDb } from '@ak-system/database'
import {
  people,
  meetings,
  meetingPeople,
  meetingNotes,
  meetingNotePeople,
  meetingNoteProjects,
  projects,
  projectPeople,
  meetingAnalyses,
  meetingPreps,
  meetingTopics,
  meetingSeries,
  meetingTypes,
  tasks,
  taskUpdates,
  workspaces,
  workspaceNotionDatabases,
  peopleNotionSources,
  notionStatusOverrides,
  notionFieldBaselines,
  backupRuns,
  seriesRoster,
  meetingRosterExceptions,
  whatsappPersonLinks,
  duplicateReviews,
  commitments,
  personTraitEvidence,
  personTraits,
  personObservations,
  personSourceScans,
  whatsappDmSummaries,
  whatsappDmMessages,
  personEmailThreads,
  voiceRecordingPeople,
  voiceSpeakerIdentities,
  voiceTranscriptSegments,
  voiceRecordings,
  voicePrints,
  harnessNodes,
  harnessEdges,
  harnessInsights,
  slackMessages,
  slackMembers,
  slackChannels,
  slackDigestTags,
  slackConnections,
  personWorkspaces,
  identityQueue,
  personAliases,
  personExternalIds,
  harnessRuns,
  harnessMutes,
  userSettings,
} from '@ak-system/database'
import { appRouter } from './index'
import { createContext, createCallerFactory } from './trpc'

export function getTestDb() {
  return getDb()
}

const TEST_SESSION = { user: { id: 'test-user', email: 'test@test.com', name: 'Test User' } }

export async function createTestCaller() {
  const db = getTestDb()
  const ctx = await createContext({ db, session: TEST_SESSION })
  const createCaller = createCallerFactory(appRouter)
  return createCaller(ctx)
}

/**
 * Clear all tables so tests don't depend on each other. Call in beforeEach.
 * Workspaces are wiped too; the next `getDb()` re-seeds the four defaults.
 */
/** Tests start with every harness source freshly synced; a suite about outages overwrites this. */
function HEALTHY_SOURCES(): string {
  const now = new Date().toISOString()
  const stamp = { lastOkAt: now, lastAttemptAt: now, lastError: null }
  return JSON.stringify(Object.fromEntries(['calendar', 'gmail', 'outlook_mail', 'slack', 'teams', 'whatsapp', 'notion', 'bank'].map((s) => [s, stamp])))
}

export async function resetDb() {
  const db = getTestDb()
  await db.delete(harnessInsights)
  await db.delete(harnessRuns)
  await db.delete(harnessMutes)
  // Tests start as an already-migrated system; the migration suite clears this stamp itself.
  await db
    .insert(userSettings)
    .values({ id: 'default', harnessLifecycleMigratedAt: 'v2:2026-01-01T00:00:00.000Z', harnessSourceStamps: HEALTHY_SOURCES(), updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({
      target: userSettings.id,
      set: {
        harnessLifecycleMigratedAt: 'v2:2026-01-01T00:00:00.000Z',
        harnessIndexPendingScopes: null,
        harnessDetectorModes: null,
        harnessSourceStamps: HEALTHY_SOURCES(),
        harnessDigestSentOn: null,
        harnessQuietStart: '22:00',
        harnessQuietEnd: '07:00',
        harnessPushDailyMax: 3,
      },
    })
  await db.delete(harnessEdges)
  await db.delete(harnessNodes)
  await db.delete(slackMessages)
  await db.delete(slackMembers)
  await db.delete(slackChannels)
  await db.delete(slackDigestTags)
  await db.delete(slackConnections)
  await db.delete(personTraitEvidence)
  await db.delete(personTraits)
  await db.delete(personObservations)
  await db.delete(personSourceScans)
  await db.delete(commitments)
  await db.delete(personEmailThreads)
  await db.delete(voicePrints)
  await db.delete(voiceSpeakerIdentities)
  await db.delete(voiceTranscriptSegments)
  await db.delete(voiceRecordingPeople)
  await db.delete(voiceRecordings)
  await db.delete(whatsappDmSummaries)
  await db.delete(whatsappDmMessages)
  await db.delete(meetingRosterExceptions)
  await db.delete(seriesRoster)
  await db.delete(whatsappPersonLinks)
  await db.delete(duplicateReviews)
  await db.delete(taskUpdates)
  await db.delete(tasks)
  await db.delete(meetingTopics)
  await db.delete(meetingPreps)
  await db.delete(meetingAnalyses)
  await db.delete(meetingNotePeople)
  await db.delete(meetingNoteProjects)
  await db.delete(projectPeople)
  await db.delete(projects)
  await db.delete(meetingNotes)
  await db.delete(meetingPeople)
  await db.delete(meetings)
  await db.delete(meetingSeries)
  await db.delete(meetingTypes)
  await db.delete(personWorkspaces)
  await db.delete(identityQueue)
  await db.delete(personAliases)
  await db.delete(personExternalIds)
  await db.delete(people)
  await db.delete(notionStatusOverrides)
  await db.delete(notionFieldBaselines)
  await db.delete(backupRuns)
  await db.delete(workspaceNotionDatabases)
  await db.delete(peopleNotionSources)
  await db.delete(workspaces)
}
