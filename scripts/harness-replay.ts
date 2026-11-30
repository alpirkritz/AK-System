/**
 * Harness replay (spec: docs/specs/harness-hardening.md, section M).
 *
 * Runs the detectors AND the lifecycle over a copy of a real database, so a rule change can
 * be judged on real data before it reaches the dashboard.
 *
 *   pnpm tsx scripts/harness-replay.ts --db /path/to/copy.sqlite [--days 30] [--now 2026-11-30T09:00:00Z] [--scratch /dir]
 *
 * It does two things, each on its own scratch copy (the file given with --db is never written):
 *
 *   1. Migration: one reasoner run on the data exactly as it is. This is what the first run
 *      after a deploy would do, and it prints how many cards that run opens.
 *   2. Replay: the last N days, two runs a day, with data hidden until the day it appeared.
 *
 * Read the replay as an UPPER BOUND ON NOISE and a LOWER BOUND ON RECALL:
 *   - nobody presses a button in a replay, so no card is ever acted on or dismissed;
 *   - a commitment closed after day D is treated as accepted and open on day D, even if it was
 *     only ever a proposal;
 *   - meeting notes typed into the meeting row, tasks edited later and calendar changes cannot
 *     be rewound, so the replay sees today's version of them;
 *   - the model and the mail classifier are off: wording is the template, and mail the
 *     deterministic rules cannot label counts as unknown, not as waiting.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

interface Args {
  db: string
  days: number
  now: Date
  /** Where the scratch copies go. Defaults to the system temp directory. */
  scratch: string
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string) => {
    const i = argv.indexOf(flag)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const db = get('--db')
  if (!db) {
    console.error('usage: tsx scripts/harness-replay.ts --db <sqlite copy> [--days 30] [--now <ISO>] [--scratch <dir>]')
    process.exit(2)
  }
  const days = Number(get('--days') ?? 30)
  const now = get('--now') ? new Date(get('--now') as string) : new Date()
  if (!Number.isFinite(days) || days < 1 || days > 120) throw new Error('--days must be between 1 and 120')
  if (Number.isNaN(now.getTime())) throw new Error('--now is not a date')
  return { db: path.resolve(db), days, now, scratch: path.resolve(get('--scratch') ?? os.tmpdir()) }
}

/** The replay writes to its scratch copies only, and will not even read a live database path. */
function refuseLiveDatabase(dbPath: string): void {
  const live = [
    process.env.DATABASE_PATH ? path.resolve(process.env.DATABASE_PATH) : null,
    path.resolve(HERE, '../apps/web/data/ak_system.sqlite'),
    '/data/ak_system.sqlite',
  ].filter((p): p is string => !!p)
  if (live.includes(dbPath)) {
    throw new Error(`refusing to run on a live database path (${dbPath}). Copy it first and pass the copy.`)
  }
  if (!fs.existsSync(dbPath)) throw new Error(`no such file: ${dbPath}`)
}

function scratchCopy(source: string, label: string, scratchRoot: string): string {
  fs.mkdirSync(scratchRoot, { recursive: true })
  const dir = fs.mkdtempSync(path.join(scratchRoot, 'harness-replay-'))
  const target = path.join(dir, `${label}.sqlite`)
  fs.copyFileSync(source, target)
  // A WAL beside the source holds its latest writes; without it the copy would be stale.
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(source + suffix)) fs.copyFileSync(source + suffix, target + suffix)
  }
  return target
}

/** Tables whose rows have a moment they came into being. `ms` columns are epoch milliseconds. */
const TIMED_TABLES: { table: string; column: string; ms?: boolean }[] = [
  { table: 'commitments', column: 'created_at' },
  { table: 'tasks', column: 'created_at' },
  { table: 'meeting_notes', column: 'created_at' },
  { table: 'meeting_analyses', column: 'created_at' },
  { table: 'person_email_threads', column: 'date' },
  { table: 'sales_documents', column: 'created_at' },
  { table: 'sales_document_payments', column: 'created_at' },
  { table: 'finance_transactions', column: 'transaction_date' },
  { table: 'whatsapp_dm_messages', column: 'ts', ms: true },
  { table: 'whatsapp_messages', column: 'ts', ms: true },
  { table: 'slack_messages', column: 'ts', ms: true },
  { table: 'teams_messages', column: 'ts', ms: true },
]

async function main() {
  const args = parseArgs(process.argv.slice(2))
  refuseLiveDatabase(args.db)

  // No model, no classifier, no Postgres: the replay is deterministic and local.
  delete process.env.GEMINI_API_KEY
  delete process.env.DATABASE_URL
  process.env.AK_DB_NO_CACHE = '1'

  const migrationPath = scratchCopy(args.db, 'migration', args.scratch)
  const replayPath = scratchCopy(args.db, 'replay', args.scratch)
  process.env.DATABASE_PATH = migrationPath

  // Relative paths: the repo root is not a workspace package, so the package names do not resolve from here.
  const { getDb, harnessInsights, harnessRuns, userSettings, sql, eq } = await import('../packages/database/src/index')
  const { reasonAndPersist, listOpenInsights, localDay, markSourceOk, HARNESS_SOURCES } = await import('../packages/api/src/index')
  type Db = ReturnType<typeof getDb>
  const run = (db: Db, statement: string) => (db as unknown as { run: (q: unknown) => unknown }).run(sql.raw(statement))
  const all = <T>(db: Db, statement: string) => (db as unknown as { all: (q: unknown) => T[] }).all(sql.raw(statement))
  const tableExists = (db: Db, table: string) =>
    all<{ name: string }>(db, `SELECT name FROM sqlite_master WHERE type='table' AND name='${table}'`).length > 0
  const noNarrative = async () => null
  // A replay has no syncs, so nothing would ever stamp the sources and every source-dependent
  // detector would answer "not configured". The replay assumes healthy inputs at each simulated
  // moment; an outage is a separate question.
  const stampSources = async (db: Db, at: Date) => {
    for (const source of HARNESS_SOURCES) await markSourceOk(db, source, at)
  }

  console.log(`\nHarness replay — source ${args.db}`)
  console.log(`now = ${args.now.toISOString()} (local day ${localDay(args.now)}), ${args.days} days\n`)

  // ── 1. Migration: what the first run after deploy does ────────────────────
  {
    const db = getDb()
    const before = await db.select({ status: harnessInsights.status }).from(harnessInsights)
    const openBefore = before.filter((r) => r.status === 'open').length
    await db.update(userSettings).set({ harnessLifecycleMigratedAt: null }).where(eq(userSettings.id, 'default'))
    await stampSources(db, args.now)
    const result = await reasonAndPersist(db, args.now, { trigger: 'replay', narrativeWriter: noNarrative })
    const rows = await db.select().from(harnessInsights)
    const openAfter = rows.filter((r) => r.status === 'open')
    const visible = await listOpenInsights(db, { limit: 200, now: args.now })
    const byKind = (list: { kind: string }[]) => {
      const counts = new Map<string, number>()
      for (const r of list) counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1)
      return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || '—'
    }
    console.log('── 1. Migration (one run on the data as it is) ──')
    console.log(`rows before: ${before.length} (${openBefore} open)`)
    console.log(`run status: ${result.status} · created ${result.created} · reopened ${result.reopened} · retired ${result.retired}`)
    const failing = result.detectors.filter((d) => d.status !== 'ok')
    if (failing.length > 0) console.log(`detectors not ok: ${failing.map((d) => `${d.name}=${d.status}${d.error ? ` (${d.error})` : ''}`).join('; ')}`)
    const noted = result.detectors.filter((d) => d.truncated || d.note)
    if (noted.length > 0) console.log(`notes: ${noted.map((d) => `${d.name}${d.truncated ? ' truncated' : ''}${d.note ? ` [${d.note}]` : ''}`).join('; ')}`)
    console.log(`open after (stored): ${openAfter.length} — live ${openAfter.filter((r) => r.mode === 'live').length}, shadow ${openAfter.filter((r) => r.mode === 'shadow').length}`)
    console.log(`  live by kind:   ${byKind(openAfter.filter((r) => r.mode === 'live'))}`)
    console.log(`  shadow by kind: ${byKind(openAfter.filter((r) => r.mode === 'shadow'))}`)
    console.log(`VISIBLE CARDS AFTER MIGRATION: ${visible.length}  (deploy is blocked above 10)`)
    for (const card of visible) console.log(`  [${card.severity}] ${card.tier} · ${card.kind} · ${card.title}`)
    // Everything this run opened must already carry a notified stamp: the migration pushes nothing.
    const openedNow = openAfter.filter((r) => r.lastFiredAt === args.now.toISOString() && (r.episode > 1 || r.createdAt === args.now.toISOString()))
    console.log(`opened by this run and left un-notified (would push): ${openedNow.filter((r) => !r.notifiedAt).length}\n`)
  }

  // ── 2. Day-by-day replay ───────────────────────────────────────────────────
  process.env.DATABASE_PATH = replayPath
  const db = getDb()
  const dayMs = 86400000
  const startMs = args.now.getTime() - args.days * dayMs

  // Start with no lifecycle history: the replay shows what the new rules would have produced.
  await db.delete(harnessInsights)
  await db.delete(harnessRuns)
  await db.update(userSettings).set({ harnessLifecycleMigratedAt: `v2:${new Date(startMs).toISOString()}` }).where(eq(userSettings.id, 'default'))

  // Rows are taken out and put back out of order (a commitment before the task it later got), and a
  // cascade must not delete what merely points at a hidden row. Foreign keys are off for this connection only.
  run(db, 'PRAGMA foreign_keys = OFF')

  // Hide everything that did not exist yet; each simulated day releases that day's rows.
  const timed = TIMED_TABLES.filter((t) => tableExists(db, t.table))
  const cut = (t: (typeof timed)[number], ms: number) => (t.ms ? `${t.column} > ${ms}` : `${t.column} > '${new Date(ms).toISOString()}'`)
  for (const t of timed) {
    run(db, `DROP TABLE IF EXISTS _future_${t.table}`)
    run(db, `CREATE TABLE _future_${t.table} AS SELECT * FROM ${t.table} WHERE ${cut(t, startMs)}`)
    run(db, `DELETE FROM ${t.table} WHERE ${cut(t, startMs)}`)
  }
  // A commitment closed later was open then. Its original status is restored on the day it was closed.
  run(db, 'DROP TABLE IF EXISTS _closed_commitments')
  run(db, "CREATE TABLE _closed_commitments AS SELECT id, status, updated_at FROM commitments WHERE status NOT IN ('proposed', 'accepted')")
  run(db, "INSERT INTO _closed_commitments SELECT id, status, updated_at FROM _future_commitments WHERE status NOT IN ('proposed', 'accepted')")
  const reopenClosed = (ms: number) =>
    run(db, `UPDATE commitments SET status = 'accepted' WHERE id IN (SELECT id FROM _closed_commitments WHERE updated_at > '${new Date(ms).toISOString()}')`)
  const closeDue = (ms: number) =>
    run(db, `UPDATE commitments SET status = (SELECT c.status FROM _closed_commitments c WHERE c.id = commitments.id) WHERE id IN (SELECT id FROM _closed_commitments WHERE updated_at <= '${new Date(ms).toISOString()}')`)

  interface KindTally { opened: number; subjects: Set<string>; maxOpen: number }
  const tally = new Map<string, KindTally>()
  const perDayVisible: number[] = []
  let partialRuns = 0

  for (let d = 1; d <= args.days; d++) {
    const dayEnd = startMs + d * dayMs
    for (const t of timed) {
      const due = t.ms ? `${t.column} <= ${dayEnd}` : `${t.column} <= '${new Date(dayEnd).toISOString()}'`
      run(db, `INSERT OR IGNORE INTO ${t.table} SELECT * FROM _future_${t.table} WHERE ${due}`)
      run(db, `DELETE FROM _future_${t.table} WHERE ${due}`)
    }
    reopenClosed(dayEnd)
    closeDue(dayEnd)

    // Two runs a day, six hours apart, so a cleared condition can pass its two clean runs.
    for (const offsetHours of [-6, 0]) {
      const at = new Date(dayEnd + offsetHours * 3600000)
      const before = new Map((await db.select({ id: harnessInsights.id, status: harnessInsights.status }).from(harnessInsights)).map((r) => [r.id, r.status]))
      await stampSources(db, at)
      const result = await reasonAndPersist(db, at, { trigger: 'replay', narrativeWriter: noNarrative })
      if (result.status !== 'ok') partialRuns++
      const after = await db.select().from(harnessInsights)
      const openByKind = new Map<string, number>()
      for (const r of after) {
        const entry = tally.get(r.kind) ?? { opened: 0, subjects: new Set<string>(), maxOpen: 0 }
        if (r.status === 'open') {
          openByKind.set(r.kind, (openByKind.get(r.kind) ?? 0) + 1)
          if (before.get(r.id) !== 'open') {
            entry.opened++
            entry.subjects.add(r.personId ?? r.dedupeKey)
          }
        }
        tally.set(r.kind, entry)
      }
      for (const [kind, count] of openByKind) {
        const entry = tally.get(kind) as KindTally
        entry.maxOpen = Math.max(entry.maxOpen, count)
      }
      if (offsetHours === 0) perDayVisible.push((await listOpenInsights(db, { limit: 200, now: at })).length)
    }
  }

  const final = await db.select().from(harnessInsights)
  console.log(`── 2. Replay of the last ${args.days} days — upper bound on noise, lower bound on recall ──`)
  console.log('kind                          mode    opened  subjects  flaps  max open  open at end')
  for (const [kind, entry] of [...tally.entries()].sort((a, b) => b[1].opened - a[1].opened)) {
    const rows = final.filter((r) => r.kind === kind)
    // A flap is a card that closed and came back: every episode after the first.
    const flaps = rows.reduce((sum, r) => sum + Math.max(0, (r.episode ?? 1) - 1), 0)
    const openNow = rows.filter((r) => r.status === 'open').length
    const mode = rows[0]?.mode ?? 'live'
    console.log(
      `${kind.padEnd(29)} ${mode.padEnd(7)} ${String(entry.opened).padStart(6)}  ${String(entry.subjects.size).padStart(8)}  ${String(flaps).padStart(5)}  ${String(entry.maxOpen).padStart(8)}  ${String(openNow).padStart(11)}`,
    )
  }
  const sorted = [...perDayVisible].sort((a, b) => a - b)
  const median = sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)] : 0
  console.log(`\nvisible cards per day (after the read-time cuts, live only): median ${median}, max ${sorted[sorted.length - 1] ?? 0}, last day ${perDayVisible[perDayVisible.length - 1] ?? 0}`)
  console.log(`runs that were not fully ok: ${partialRuns} of ${args.days * 2}`)
  console.log(`\nscratch copies (safe to delete): ${path.dirname(migrationPath)}  ${path.dirname(replayPath)}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
