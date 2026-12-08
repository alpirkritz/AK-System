#!/usr/bin/env node
/**
 * Recreates tasks that a meeting's action items still point at but that no longer exist
 * (docs/specs/meeting-tasks-local-first.md). Recovered tasks are plain local tasks
 * (source 'manual', no Notion sync).
 *
 *   node scripts/recover-meeting-tasks.mjs <db.sqlite> [--days 14] [--apply]
 *
 * Dry-run by default: prints what would be recreated, per meeting. With --apply it writes to the
 * given file — take a backup first, and never point it at the live production DB without a go-ahead.
 */
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'

const require = createRequire(new URL('../packages/database/package.json', import.meta.url))
const Database = require('better-sqlite3')

const args = process.argv.slice(2)
const file = args.find((a) => !a.startsWith('--') && a !== args[args.indexOf('--days') + 1])
const apply = args.includes('--apply')
const daysIdx = args.indexOf('--days')
const days = daysIdx >= 0 ? Number(args[daysIdx + 1]) : 14
if (!file || !Number.isFinite(days)) {
  console.error('usage: recover-meeting-tasks.mjs <db.sqlite> [--days 14] [--apply]')
  process.exit(1)
}

const db = new Database(file)
db.pragma('foreign_keys = ON')
const cutoff = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)

const self = db.prepare("select id from people where id like 'p_me_%' limit 1").get()
const alive = new Set(db.prepare('select id from tasks').pluck().all())
// A merged or deleted person / project / world must not block the insert: fall back to none.
const exists = (table) => {
  const ids = new Set(db.prepare(`select id from ${table}`).pluck().all())
  return (id) => (id && ids.has(id) ? id : null)
}
const personOk = exists('people')
const projectOk = exists('projects')
const workspaceOk = exists('workspaces')
const analyses = db
  .prepare(
    `select a.id, a.meeting_id, a.action_items_json, m.title, m.date, m.project_id, m.workspace_id
       from meeting_analyses a join meetings m on m.id = a.meeting_id
      where m.date >= ? and a.action_items_json is not null`,
  )
  .all(cutoff)

const insertTask = db.prepare(
  `insert into tasks (id, title, meeting_id, project_id, assignee_id, due_date, done, status, priority, source,
                      workspace_id, sync_to_notion, created_at, updated_at)
   values (?, ?, ?, ?, ?, ?, 0, 'not_started', 'medium', 'manual', ?, 0, ?, ?)`,
)
const setItems = db.prepare('update meeting_analyses set action_items_json = ?, updated_at = ? where id = ?')
const linkCommitment = db.prepare(
  "update commitments set task_id = ?, status = 'accepted', updated_at = ? where id = ? and task_id is null",
)

let total = 0
const run = db.transaction(() => {
  for (const a of analyses) {
    let items
    try {
      items = JSON.parse(a.action_items_json)
    } catch {
      continue
    }
    const lost = items.filter((i) => i.taskId && !alive.has(i.taskId) && !i.dismissed)
    if (lost.length === 0) continue
    console.log(`\n${a.date}  ${a.title}  (${a.meeting_id})`)
    for (const item of lost) {
      console.log(`  - [${item.owner ?? '—'}] ${String(item.content).slice(0, 90)}`)
      total++
      if (!apply) continue
      const now = new Date().toISOString()
      const id = 't' + Date.now() + randomBytes(3).toString('hex').slice(0, 5)
      const assignee = personOk(item.personId) ?? self?.id ?? null
      insertTask.run(id, item.content, a.meeting_id, projectOk(a.project_id), assignee, a.date, workspaceOk(a.workspace_id), now, now)
      if (item.commitmentId) linkCommitment.run(id, now, item.commitmentId)
      item.taskId = id
      alive.add(id)
    }
    if (apply) setItems.run(JSON.stringify(items), new Date().toISOString(), a.id)
  }
})
run()

console.log(`\n${apply ? 'Recreated' : 'Would recreate'} ${total} task(s) from meetings since ${cutoff}.`)
if (!apply) console.log('Dry run — pass --apply to write.')
