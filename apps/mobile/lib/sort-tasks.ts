import { isOverdueOpenTask, todayKey } from './task-due'

const PRIORITY_RANK: Record<string, number> = {
  high: 0,
  medium: 1,
  low: 2,
}

export type TaskDueGroup = 'overdue' | 'upcoming' | 'done' | 'cancelled'

export const TASK_DUE_GROUP_LABEL: Record<TaskDueGroup, string> = {
  overdue: 'באיחור',
  upcoming: 'לא באיחור',
  done: 'הושלמו',
  cancelled: 'בוטלו',
}

const GROUP_ORDER: TaskDueGroup[] = ['overdue', 'upcoming', 'done', 'cancelled']

function dueGroup(
  task: { done?: boolean | null; status?: string | null; dueDate?: string | null },
  today: string,
): TaskDueGroup {
  const status = task.status ?? (task.done ? 'done' : 'not_started')
  if (status === 'cancelled') return 'cancelled'
  if (task.done || status === 'done') return 'done'
  return isOverdueOpenTask(task, today) ? 'overdue' : 'upcoming'
}

/** Calendar day, or a sentinel that sorts after every real due day. */
function dueKey(dueDate?: string | null): string {
  const day = dueDate?.slice(0, 10)
  return day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : '9999-12-31'
}

/**
 * Web tasks-page default: high priority first, then nearest due date.
 * Missing due dates stay last inside their priority.
 */
type PriorityDueTask = { priority?: string | null; dueDate?: string | null }

export function sortTasksByPriorityThenDue<T>(tasks: T[]): T[] {
  return [...tasks].sort((a, b) => {
    const left = a as PriorityDueTask
    const right = b as PriorityDueTask
    const pa = PRIORITY_RANK[left.priority ?? 'medium'] ?? 1
    const pb = PRIORITY_RANK[right.priority ?? 'medium'] ?? 1
    if (pa !== pb) return pa - pb
    return dueKey(left.dueDate).localeCompare(dueKey(right.dueDate))
  })
}

/**
 * Split a list into באיחור, לא באיחור, הושלמו, בוטלו.
 * Relative order inside each group is the order of `tasks`, so the caller sorts first.
 * Empty groups are omitted.
 */
type DueStateTask = { done?: boolean | null; status?: string | null; dueDate?: string | null }

export function groupTasksByDueState<T>(
  tasks: T[],
  today = todayKey(),
): { key: TaskDueGroup; label: string; tasks: T[] }[] {
  const buckets = new Map<TaskDueGroup, T[]>(GROUP_ORDER.map((key) => [key, []]))
  for (const task of tasks) buckets.get(dueGroup(task as DueStateTask, today))!.push(task)
  return GROUP_ORDER.flatMap((key) => {
    const items = buckets.get(key) ?? []
    return items.length ? [{ key, label: TASK_DUE_GROUP_LABEL[key], tasks: items }] : []
  })
}

/** Keep group order, but stop after `limit` tasks. */
export function limitTaskGroups<T>(
  groups: { key: TaskDueGroup; label: string; tasks: T[] }[],
  limit: number,
): { key: TaskDueGroup; label: string; tasks: T[] }[] {
  let left = limit
  const out: { key: TaskDueGroup; label: string; tasks: T[] }[] = []
  for (const group of groups) {
    if (left <= 0) break
    const tasks = group.tasks.slice(0, left)
    left -= tasks.length
    if (tasks.length) out.push({ ...group, tasks })
  }
  return out
}

// ── Sort keys (mirror of apps/web/src/lib/sort-keys.ts) ───────────────────────

export const TASK_SORT_KEYS = [
  'priority_high',
  'priority_low',
  'due_asc',
  'due_desc',
  'status_workflow',
  'status_reverse',
  'created_desc',
  'created_asc',
] as const

export type TaskSortKey = (typeof TASK_SORT_KEYS)[number]

export const TASK_SORT_LABELS: Record<TaskSortKey, string> = {
  priority_high: 'עדיפות (גבוהה קודם)',
  priority_low: 'עדיפות (נמוכה קודם)',
  due_asc: 'תאריך יעד (קרוב)',
  due_desc: 'תאריך יעד (רחוק)',
  status_workflow: 'סטטוס (זרימת עבודה)',
  status_reverse: 'סטטוס (הפוך)',
  created_desc: 'נוצר (חדשות קודם)',
  created_asc: 'נוצר (ישנות קודם)',
}

export type TaskSortPref = { primary: TaskSortKey; thenBy: TaskSortKey | 'none' }

/** Web defaults: tasks page by priority then due; dashboard by due then priority. */
export const DEFAULT_TASKS_PAGE_SORT: TaskSortPref = { primary: 'priority_high', thenBy: 'due_asc' }
export const DEFAULT_DASHBOARD_SORT: TaskSortPref = { primary: 'due_asc', thenBy: 'priority_high' }

/** Accepts whatever `settings.listSort.get` returned; falls back when it is missing or unknown. */
export function parseTaskSortPref(value: unknown, fallback: TaskSortPref): TaskSortPref {
  const raw = value as { primary?: unknown; thenBy?: unknown } | null | undefined
  const isKey = (k: unknown): k is TaskSortKey =>
    typeof k === 'string' && (TASK_SORT_KEYS as readonly string[]).includes(k)
  if (!raw || !isKey(raw.primary)) return fallback
  return { primary: raw.primary, thenBy: isKey(raw.thenBy) ? raw.thenBy : 'none' }
}

const STATUS_RANK: Record<string, number> = {
  not_started: 0,
  pending: 1,
  in_progress: 2,
  blocked: 3,
  done: 4,
  cancelled: 5,
}

type SortableTask = {
  id?: string
  priority?: string | null
  dueDate?: string | null
  status?: string | null
  createdAt?: string | null
}

function compareByKey(a: SortableTask, b: SortableTask, key: TaskSortKey): number {
  const priority = (t: SortableTask) => PRIORITY_RANK[t.priority ?? 'medium'] ?? 1
  const status = (t: SortableTask) => STATUS_RANK[t.status ?? 'not_started'] ?? 99
  const day = (t: SortableTask) => t.dueDate?.slice(0, 10) || ''
  switch (key) {
    case 'priority_high':
      return priority(a) - priority(b)
    case 'priority_low':
      return priority(b) - priority(a)
    case 'due_asc':
      return (day(a) || '9999-12-31').localeCompare(day(b) || '9999-12-31')
    case 'due_desc': {
      // Tasks without a due date stay last in both directions.
      if (!day(a) !== !day(b)) return day(a) ? -1 : 1
      return day(b).localeCompare(day(a))
    }
    case 'status_workflow':
      return status(a) - status(b)
    case 'status_reverse':
      return status(b) - status(a)
    case 'created_desc':
      return (b.createdAt ?? '').localeCompare(a.createdAt ?? '')
    case 'created_asc':
      return (a.createdAt ?? '').localeCompare(b.createdAt ?? '')
  }
}

/** Primary key, then the tie-breaker, then id so the order is stable between renders. */
export function sortTasksBy<T>(tasks: T[], pref: TaskSortPref): T[] {
  return [...tasks].sort((left, right) => {
    const a = left as SortableTask
    const b = right as SortableTask
    const first = compareByKey(a, b, pref.primary)
    if (first !== 0) return first
    if (pref.thenBy !== 'none' && pref.thenBy !== pref.primary) {
      const second = compareByKey(a, b, pref.thenBy)
      if (second !== 0) return second
    }
    return (a.id ?? '').localeCompare(b.id ?? '')
  })
}
