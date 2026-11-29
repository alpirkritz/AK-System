/**
 * Owner control for the Slack cron (commitment scan + behavioral digests): on/off switch and
 * last-run status, stored on user_settings so the UI (Settings > Slack, /agents/manage) can show
 * and drive it. The API route stays the thing the OS cron calls.
 */
import { eq } from 'drizzle-orm'
import { userSettings, type getDb } from '@ak-system/database'
import { scanSlackCommitments, type SlackCommitmentScanResult } from './slack'
import { tagSlackDigests, type SlackDigestRunResult } from './slack-behavioral'

type Db = ReturnType<typeof getDb>
const SETTINGS_ID = 'default'

export interface SlackCronRunResult {
  commitments: { channels: number; commitments: number } | null
  digests: SlackDigestRunResult | null
  errors: string[]
}

export interface SlackCronStatus {
  enabled: boolean
  lastRunAt: string | null
  lastResult: (Partial<SlackCronRunResult> & { error?: string }) | null
}

async function upsertSettings(db: Db, patch: Record<string, unknown>) {
  const now = new Date().toISOString()
  const [row] = await db.select({ id: userSettings.id }).from(userSettings).where(eq(userSettings.id, SETTINGS_ID)).limit(1)
  if (row) await db.update(userSettings).set(patch).where(eq(userSettings.id, SETTINGS_ID))
  else await db.insert(userSettings).values({ id: SETTINGS_ID, updatedAt: now, ...patch })
}

export async function getSlackCronStatus(db: Db): Promise<SlackCronStatus> {
  const [row] = await db
    .select({ enabled: userSettings.slackCronEnabled, at: userSettings.slackCronLastRunAt, result: userSettings.slackCronLastResult })
    .from(userSettings)
    .where(eq(userSettings.id, SETTINGS_ID))
    .limit(1)
  let lastResult: SlackCronStatus['lastResult'] = null
  try {
    lastResult = row?.result ? JSON.parse(row.result) : null
  } catch {
    lastResult = null
  }
  return { enabled: row?.enabled !== false, lastRunAt: row?.at ?? null, lastResult }
}

export async function setSlackCronEnabled(db: Db, enabled: boolean): Promise<void> {
  await upsertSettings(db, { slackCronEnabled: enabled })
}

export async function recordSlackCronRun(db: Db, result: SlackCronRunResult | { error: string }, now = new Date()): Promise<void> {
  await upsertSettings(db, { slackCronLastRunAt: now.toISOString(), slackCronLastResult: JSON.stringify(result) })
}

/** Scan + tag. Each half is isolated: a failed scan never blocks tagging and vice versa. */
export async function runSlackCron(
  db: Db,
  deps: {
    scan?: (db: Db) => Promise<SlackCommitmentScanResult>
    tag?: (db: Db) => Promise<SlackDigestRunResult>
  } = {},
): Promise<{ result: SlackCronRunResult; scan: SlackCommitmentScanResult | null }> {
  const result: SlackCronRunResult = { commitments: null, digests: null, errors: [] }
  let scan: SlackCommitmentScanResult | null = null
  try {
    scan = await (deps.scan ?? ((d) => scanSlackCommitments(d)))(db)
    result.commitments = { channels: scan.channels, commitments: scan.commitments }
  } catch (err) {
    result.errors.push(`scan: ${err instanceof Error ? err.message : String(err)}`)
  }
  try {
    result.digests = await (deps.tag ?? ((d) => tagSlackDigests(d)))(db)
  } catch (err) {
    result.errors.push(`digests: ${err instanceof Error ? err.message : String(err)}`)
  }
  await recordSlackCronRun(db, result)
  return { result, scan }
}
