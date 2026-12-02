/**
 * Import an org chart JSON ({ world, root, rows[] }) into the database `DATABASE_PATH` / `DATABASE_URL` points at.
 * Idempotent; re-run after adding titles or nicknames to the JSON. Titles typed in the app are kept.
 *
 *   pnpm exec tsx scripts/import-org-chart.ts scripts/data/dragontail-org-chart.json
 *
 * Spec: docs/specs/org-chart-stakeholders.md
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { getDb } from '../packages/database/src/index'
import { importOrgChart, writeOrgMarkdown } from '../packages/api/src/services/org-chart'

async function main() {
  const file = process.argv[2]
  if (!file) throw new Error('usage: import-org-chart.ts <chart.json>')
  const data = JSON.parse(readFileSync(resolve(file), 'utf8')) as { world: string; root?: string; rows: Parameters<typeof importOrgChart>[1]['rows'] }
  const db = getDb()
  const res = await importOrgChart(db, { worldId: data.world, rootName: data.root ?? null, rows: data.rows })
  console.log(JSON.stringify({ created: res.created.length, updated: res.updated.length, skippedOutsideRoot: res.skippedOutsideRoot, ambiguous: res.ambiguous, aliasConflicts: res.aliasConflicts, linkedAcrossScripts: res.linkedAcrossScripts }, null, 2))
  process.env.ABC_ROOT ??= process.cwd()
  console.log('markdown:', await writeOrgMarkdown(db, data.world))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
