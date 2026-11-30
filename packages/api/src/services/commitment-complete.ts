/**
 * "Done" for a commitment (spec: harness-hardening, section F).
 *
 * `dismissed` means "this was never a real commitment" and is used as a negative example
 * when scanning chats. A commitment that was kept is a different thing, so it gets its own
 * status: `done`.
 */
import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import { commitments, harnessInsights, tasks, type getDb } from '@ak-system/database'
import { syncItemFromCommitment } from './action-item-link'
import { closeInsightsForCommitment } from './harness-reasoner'

type Db = ReturnType<typeof getDb>

const CLOSED_TASK_STATUSES = ['done', 'cancelled']

/** Mark a commitment as delivered. Returns false when it does not exist or was already closed. */
export async function completeCommitment(db: Db, commitmentId: string, now = new Date()): Promise<boolean> {
  const [row] = await db.select({ status: commitments.status }).from(commitments).where(eq(commitments.id, commitmentId))
  if (!row || row.status === 'done' || row.status === 'dismissed') return false
  const nowIso = now.toISOString()
  await db.update(commitments).set({ status: 'done', doneAt: nowIso, updatedAt: nowIso }).where(eq(commitments.id, commitmentId))
  await closeInsightsForCommitment(db, commitmentId, now)
  await syncItemFromCommitment(db, commitmentId)
  return true
}

/**
 * Nine places write `tasks`, so there is no hook on closing one. Instead, every reasoner run
 * closes accepted commitments whose task is done or cancelled, before the detectors look.
 */
export async function reconcileCommitmentsWithTasks(db: Db, now = new Date()): Promise<number> {
  const rows = await db
    .select({ id: commitments.id })
    .from(commitments)
    .innerJoin(tasks, eq(tasks.id, commitments.taskId))
    .where(and(eq(commitments.status, 'accepted'), isNotNull(commitments.taskId), inArray(tasks.status, CLOSED_TASK_STATUSES)))
  for (const row of rows) await completeCommitment(db, row.id, now)
  return rows.length
}

/** "טיפלתי" on a card about commitments: the commitments themselves are done, not just the card. */
export async function completeCommitmentsOfInsight(db: Db, insightId: string, now = new Date()): Promise<number> {
  const [row] = await db.select({ materialKey: harnessInsights.materialKey }).from(harnessInsights).where(eq(harnessInsights.id, insightId))
  if (!row?.materialKey) return 0
  let ids: unknown = []
  try {
    ids = JSON.parse(row.materialKey)
  } catch {
    return 0
  }
  let done = 0
  for (const id of Array.isArray(ids) ? ids : []) {
    if (typeof id !== 'string' || !id.startsWith('commitment:')) continue
    if (await completeCommitment(db, id.slice('commitment:'.length), now)) done++
  }
  return done
}

/** Open tasks behind the commitments a card is about ("סגור גם את המשימות"). The caller closes them. */
export async function completeTasksOfInsight(db: Db, insightId: string): Promise<string[]> {
  const [row] = await db.select({ materialKey: harnessInsights.materialKey }).from(harnessInsights).where(eq(harnessInsights.id, insightId))
  let ids: unknown = []
  try {
    ids = JSON.parse(row?.materialKey ?? '[]')
  } catch {
    return []
  }
  const commitmentIds = (Array.isArray(ids) ? ids : []).filter((id): id is string => typeof id === 'string' && id.startsWith('commitment:')).map((id) => id.slice('commitment:'.length))
  if (commitmentIds.length === 0) return []
  const rows = await db
    .select({ taskId: tasks.id, status: tasks.status })
    .from(commitments)
    .innerJoin(tasks, eq(tasks.id, commitments.taskId))
    .where(inArray(commitments.id, commitmentIds))
  return [...new Set(rows.filter((r) => !CLOSED_TASK_STATUSES.includes(r.status)).map((r) => r.taskId))]
}
