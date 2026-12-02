/**
 * Org charts per world (Dragontail, later DAZ …), stored on `person_workspaces`:
 * `reportsToPersonId` is the chart edge, `title` / `location` / `employmentType` /
 * `stakeholderNotes` are the per-world facts, and nicknames live in `person_aliases`
 * (shared with the rest of the app, so "טינקו" resolves everywhere).
 *
 * Spec: docs/specs/org-chart-stakeholders.md
 */
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { getDb, people, personAliases, personWorkspaces, workspaces } from '@ak-system/database'
import { addAlias, AliasConflictError, normalizeAlias, resolvePerson } from './person-resolution'
import { ensureSelfPerson } from './self-person'

type Db = ReturnType<typeof getDb>


// ---------------------------------------------------------------------------------------------
// Cross-script matching: "Dor Perez" ↔ "דור פרץ"
// ---------------------------------------------------------------------------------------------

const LATIN_DIGRAPHS: [RegExp, string][] = [
  [/sh/g, 'S'], [/tz/g, 'S'], [/ts/g, 'S'], [/ch/g, 'K'], [/kh/g, 'K'], [/th/g, 'T'], [/ph/g, 'P'],
]
const LATIN_CLASS: Record<string, string> = {
  b: 'B', g: 'G', j: 'G', d: 'D', z: 'S', s: 'S', t: 'T', k: 'K', c: 'K', q: 'K', l: 'L', m: 'M', n: 'N', p: 'P', f: 'P', r: 'R', x: 'KS',
}
const HEBREW_CLASS: Record<string, string> = {
  ב: 'B', ג: 'G', ד: 'D', ז: 'S', ס: 'S', צ: 'S', ץ: 'S', ש: 'S', ט: 'T', ת: 'T', כ: 'K', ך: 'K', ק: 'K', ח: 'K', ל: 'L', מ: 'M', ם: 'M', נ: 'N', ן: 'N', פ: 'P', ף: 'P', ר: 'R',
}

/** Consonant skeleton of one name token, ignoring vowels and matres lectionis (א ה ו י ע, a e i o u y w h). */
function skeleton(token: string): string {
  let t = token.normalize('NFKC').toLowerCase().replace(/[֑-ׇ]/g, '').replace(/[^\p{L}]/gu, '')
  if (/[א-ת]/.test(t)) return [...t].map((c) => HEBREW_CLASS[c] ?? '').join('').replace(/(.)\1+/g, '$1')
  for (const [re, v] of LATIN_DIGRAPHS) t = t.replace(re, v)
  return [...t].map((c) => (/[A-Z]/.test(c) ? c : LATIN_CLASS[c] ?? '')).join('').replace(/(.)\1+/g, '$1')
}

/** Order-insensitive key for a name with at least two usable tokens; null when too thin to trust. */
export function translitKey(name: string): string | null {
  const parts = name.replace(',', ' ').split(/\s+/).map(skeleton).filter((p) => p.length >= 1)
  const total = name.replace(',', ' ').split(/\s+/).filter(Boolean).length
  if (parts.length < 2 || parts.length !== total || parts.join('').length < 4) return null
  return parts.sort().join(' ')
}

export interface OrgChartRow {
  /** "Last, First" (as exported from HR) or a plain display name */
  name: string
  supervisor?: string | null
  location?: string | null
  /** FTE | Contractor */
  type?: string | null
  title?: string | null
  /** Nicknames in any language: דוד, טינקו, Tinko … */
  aliases?: string[]
  /** Exact name of a person already in the app who IS this chart row ("Matti" for "Matityahu Brand"). Skips guessing. */
  existingName?: string | null
}

export interface OrgImportResult {
  created: string[]
  updated: string[]
  /** Chart names that could mean more than one existing person — left untouched for review */
  ambiguous: { name: string; candidates: string[] }[]
  /** Nicknames that already belong to someone else */
  aliasConflicts: { person: string; alias: string; owner: string }[]
  /** Chart names matched to an existing person written in another script; the chart name was saved as an alias */
  linkedAcrossScripts: { name: string; existing: string }[]
  skippedOutsideRoot: number
}

/** "Kotin, David" → "David Kotin"; names without a comma stay as they are. */
export function displayNameFromChart(raw: string): string {
  const name = raw.trim().replace(/\s+/g, ' ')
  const m = name.match(/^([^,]+),\s*(.+)$/)
  return m ? `${m[2]!.trim()} ${m[1]!.trim()}` : name
}

function employmentFrom(type: string | null | undefined): 'fte' | 'contractor' | null {
  const t = (type ?? '').trim().toLowerCase()
  if (!t) return null
  if (t.startsWith('contract')) return 'contractor'
  if (t === 'fte' || t.startsWith('full')) return 'fte'
  return null
}

function newId(prefix: string): string {
  return prefix + Date.now() + Math.random().toString(36).slice(2, 7)
}

/** Keys of `rows` in the subtree under `rootName` (inclusive). No root = everything. */
function subtreeNames(rows: OrgChartRow[], rootName?: string | null): Set<string> | null {
  if (!rootName) return null
  const key = (n: string) => normalizeAlias(displayNameFromChart(n))
  const children = new Map<string, string[]>()
  for (const r of rows) {
    if (!r.supervisor) continue
    const list = children.get(key(r.supervisor)) ?? []
    list.push(key(r.name))
    children.set(key(r.supervisor), list)
  }
  const out = new Set<string>()
  const stack = [key(rootName)]
  while (stack.length) {
    const k = stack.pop()!
    if (out.has(k)) continue
    out.add(k)
    stack.push(...(children.get(k) ?? []))
  }
  return out
}

/**
 * Idempotent import. Every name is first matched against existing people (name or any alias)
 * so nobody is duplicated; only an unmatched name creates an unconfirmed person. A name that
 * could be several people is reported, never guessed.
 */
export async function importOrgChart(
  db: Db,
  input: { worldId: string; rows: OrgChartRow[]; rootName?: string | null; relationLabelFor?: 'auto' },
): Promise<OrgImportResult> {
  const [world] = await db.select({ id: workspaces.id, parentId: workspaces.parentId }).from(workspaces).where(eq(workspaces.id, input.worldId)).limit(1)
  if (!world) throw new Error('העולם לא נמצא')
  if (world.parentId) throw new Error('org chart שייך לעולם, לא ל-workspace')

  const result: OrgImportResult = { created: [], updated: [], ambiguous: [], aliasConflicts: [], linkedAcrossScripts: [], skippedOutsideRoot: 0 }
  const keep = subtreeNames(input.rows, input.rootName)
  const rows = input.rows.filter((r) => {
    const ok = !keep || keep.has(normalizeAlias(displayNameFromChart(r.name)))
    if (!ok) result.skippedOutsideRoot++
    return ok
  })

  const self = await ensureSelfPerson(db)
  const now = new Date().toISOString()
  const idByKey = new Map<string, string>()
  const nameByKey = new Map<string, string>()

  // Existing people written in Hebrew, keyed by consonant skeleton, for cross-script matching.
  const hebrewByKey = new Map<string, { id: string; name: string }[]>()
  for (const p of await db.select({ id: people.id, name: people.name }).from(people)) {
    if (!/[א-ת]/.test(p.name)) continue
    const k = translitKey(p.name)
    if (k) hebrewByKey.set(k, [...(hebrewByKey.get(k) ?? []), p])
  }

  // Pass 1: resolve or create every person.
  for (const row of rows) {
    const display = displayNameFromChart(row.name)
    const key = normalizeAlias(display)
    let personId: string | null = null
    if (row.existingName?.trim()) {
      const wanted = normalizeAlias(row.existingName)
      const hits = (await db.select({ id: people.id, name: people.name }).from(people)).filter((p) => normalizeAlias(p.name) === wanted)
      if (hits.length === 1) {
        personId = hits[0]!.id
        result.linkedAcrossScripts.push({ name: display, existing: hits[0]!.name })
        try {
          await addAlias(db, personId, display, 'sync', { origin: 'org_chart' })
        } catch (err) {
          if (!(err instanceof AliasConflictError)) throw err
        }
        idByKey.set(key, personId)
        nameByKey.set(key, display)
        continue
      }
      result.ambiguous.push({ name: display, candidates: hits.map((h) => h.name) })
      continue
    }
    const res = await resolvePerson(db, { name: display })
    if (res.kind === 'match') {
      personId = res.personId
    } else if (res.kind === 'suggestion') {
      result.ambiguous.push({ name: display, candidates: res.candidates.map((c) => c.name) })
      continue
    } else if (hebrewByKey.has(translitKey(display) ?? '\0')) {
      const hits = hebrewByKey.get(translitKey(display)!)!
      if (hits.length > 1) {
        result.ambiguous.push({ name: display, candidates: hits.map((h) => h.name) })
        continue
      }
      personId = hits[0]!.id
      result.linkedAcrossScripts.push({ name: display, existing: hits[0]!.name })
      try {
        await addAlias(db, personId, display, 'sync', { origin: 'org_chart' })
      } catch (err) {
        if (!(err instanceof AliasConflictError)) throw err
      }
    } else {
      personId = newId('p_org_')
      await db.insert(people).values({
        id: personId,
        name: display,
        status: 'unconfirmed',
        source: 'org_chart',
        createdAt: now,
      })
    }
    if (normalizeAlias(self.name) === key) personId = self.id
    idByKey.set(key, personId)
    nameByKey.set(key, display)
  }

  // Pass 2: chart rows + aliases.
  const selfAncestors = new Set<string>()
  const rowByKey = new Map(rows.map((r) => [normalizeAlias(displayNameFromChart(r.name)), r]))
  for (let cur = rowByKey.get(normalizeAlias(self.name)); cur?.supervisor; ) {
    const k = normalizeAlias(displayNameFromChart(cur.supervisor))
    if (selfAncestors.has(k)) break
    selfAncestors.add(k)
    cur = rowByKey.get(k)
  }
  const selfKey = normalizeAlias(self.name)

  for (const row of rows) {
    const display = displayNameFromChart(row.name)
    const key = normalizeAlias(display)
    const personId = idByKey.get(key)
    if (!personId) continue
    const supKey = row.supervisor ? normalizeAlias(displayNameFromChart(row.supervisor)) : null
    const reportsTo = supKey ? idByKey.get(supKey) ?? null : null

    let relation = 'colleague'
    if (selfAncestors.has(key)) relation = 'manager'
    else if (supKey === selfKey) relation = 'direct_report'

    const values = {
      relationshipType: relation,
      reportsToPersonId: reportsTo === personId ? null : reportsTo,
      location: row.location?.trim() || null,
      employmentType: employmentFrom(row.type),
      updatedAt: now,
    }
    const [existing] = await db
      .select({ id: personWorkspaces.id, title: personWorkspaces.title })
      .from(personWorkspaces)
      .where(and(eq(personWorkspaces.personId, personId), eq(personWorkspaces.workspaceId, input.worldId)))
      .limit(1)
    if (existing) {
      // A title typed in the app is never overwritten by an empty chart cell.
      await db
        .update(personWorkspaces)
        .set({ ...values, title: row.title?.trim() || existing.title })
        .where(eq(personWorkspaces.id, existing.id))
      result.updated.push(display)
    } else {
      await db.insert(personWorkspaces).values({
        id: newId('pw_'),
        personId,
        workspaceId: input.worldId,
        title: row.title?.trim() || null,
        notes: null,
        createdAt: now,
        ...values,
      })
      result.created.push(display)
    }

    for (const alias of row.aliases ?? []) {
      try {
        await addAlias(db, personId, alias, 'sync', { origin: 'org_chart' })
      } catch (err) {
        if (!(err instanceof AliasConflictError)) throw err
        result.aliasConflicts.push({ person: display, alias, owner: err.ownerName })
      }
    }
  }
  return result
}

// ---------------------------------------------------------------------------------------------
// Reading the chart
// ---------------------------------------------------------------------------------------------

export interface OrgMember {
  personId: string
  name: string
  aliases: string[]
  title: string | null
  location: string | null
  employmentType: string | null
  stakeholderNotes: string | null
  managerId: string | null
}

export interface OrgChart {
  worldId: string
  worldName: string
  selfId: string | null
  members: OrgMember[]
}

/** Worlds with an org chart loaded: at least one member with an employment type or a reporting line. */
export async function listOrgWorlds(db: Db): Promise<{ id: string; name: string }[]> {
  const worlds = await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(isNull(workspaces.parentId))
  const rows = await db
    .select({ workspaceId: personWorkspaces.workspaceId, e: personWorkspaces.employmentType, m: personWorkspaces.reportsToPersonId })
    .from(personWorkspaces)
    .where(inArray(personWorkspaces.workspaceId, worlds.map((w) => w.id).concat('_none_')))
  const withChart = new Set(rows.filter((r) => r.e || r.m).map((r) => r.workspaceId))
  return worlds.filter((w) => withChart.has(w.id))
}

export async function loadOrgChart(db: Db, worldId: string): Promise<OrgChart | null> {
  const [world] = await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(eq(workspaces.id, worldId)).limit(1)
  if (!world) return null
  const rows = await db.select().from(personWorkspaces).where(eq(personWorkspaces.workspaceId, worldId))
  if (rows.length === 0) return { worldId, worldName: world.name, selfId: null, members: [] }
  const ids = rows.map((r) => r.personId)
  const ppl = await db.select({ id: people.id, name: people.name }).from(people).where(inArray(people.id, ids))
  const nameById = new Map(ppl.map((p) => [p.id, p.name]))
  const aliasRows = await db.select({ personId: personAliases.personId, alias: personAliases.alias }).from(personAliases).where(inArray(personAliases.personId, ids))
  const aliasesBy = new Map<string, string[]>()
  for (const a of aliasRows) aliasesBy.set(a.personId, [...(aliasesBy.get(a.personId) ?? []), a.alias])
  const self = await ensureSelfPerson(db)
  return {
    worldId,
    worldName: world.name,
    selfId: ids.includes(self.id) ? self.id : null,
    members: rows
      .filter((r) => nameById.has(r.personId))
      .map((r) => ({
        personId: r.personId,
        name: nameById.get(r.personId)!,
        aliases: aliasesBy.get(r.personId) ?? [],
        title: r.title,
        location: r.location,
        employmentType: r.employmentType,
        stakeholderNotes: r.stakeholderNotes,
        managerId: r.reportsToPersonId,
      })),
  }
}

// ---------------------------------------------------------------------------------------------
// Relations
// ---------------------------------------------------------------------------------------------

export type OrgRelation = 'self' | 'manager' | 'skip-level' | 'above' | 'peer' | 'direct report' | 'indirect report' | 'other branch'

function chainUp(byId: Map<string, OrgMember>, id: string): string[] {
  const out: string[] = []
  const seen = new Set([id])
  for (let cur = byId.get(id)?.managerId; cur && !seen.has(cur); cur = byId.get(cur)?.managerId) {
    out.push(cur)
    seen.add(cur)
  }
  return out
}

export function relationToSelf(chart: OrgChart, personId: string): OrgRelation | null {
  if (!chart.selfId) return null
  if (personId === chart.selfId) return 'self'
  const byId = new Map(chart.members.map((m) => [m.personId, m]))
  const mine = chainUp(byId, chart.selfId)
  const theirs = chainUp(byId, personId)
  if (mine[0] === personId) return 'manager'
  if (mine[1] === personId) return 'skip-level'
  if (mine.includes(personId)) return 'above'
  if (theirs[0] === chart.selfId) return 'direct report'
  if (theirs.includes(chart.selfId)) return 'indirect report'
  if (byId.get(personId)?.managerId && byId.get(personId)?.managerId === byId.get(chart.selfId)?.managerId) return 'peer'
  return 'other branch'
}

const RELATION_HE: Record<OrgRelation, string> = {
  self: 'אתה',
  manager: 'המנהל הישיר שלך',
  'skip-level': 'המנהל של המנהל שלך',
  above: 'בכיר בשרשרת מעליך',
  peer: 'עמית (אותו מנהל)',
  'direct report': 'כפוף ישיר שלך',
  'indirect report': 'כפוף עקיף שלך',
  'other branch': 'ענף אחר בארגון',
}

// ---------------------------------------------------------------------------------------------
// Finding people in free text
// ---------------------------------------------------------------------------------------------

function plain(s: string): string {
  return ` ${s.normalize('NFKC').toLowerCase().replace(/[֑-ׇ]/g, '').replace(/[׳'’`´]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
}

export interface MentionResult {
  matched: OrgMember[]
  /** A first name that fits several members; the model must not pick silently. */
  ambiguous: { token: string; candidates: OrgMember[] }[]
}

export function findMentions(chart: OrgChart, text: string): MentionResult {
  const hay = plain(text)
  const matched = new Map<string, OrgMember>()
  const firstNames = new Map<string, OrgMember[]>()
  for (const m of chart.members) {
    const forms = new Set<string>([plain(m.name), ...m.aliases.map(plain)])
    const parts = m.name.trim().split(/\s+/)
    if (parts.length > 1) forms.add(plain(`${parts.slice(1).join(' ')} ${parts[0]}`))
    for (const f of forms) if (f.trim().length >= 2 && hay.includes(f)) matched.set(m.personId, m)
    const first = parts[0] ? plain(parts[0]).trim() : ''
    if (first.length >= 3) firstNames.set(first, [...(firstNames.get(first) ?? []), m])
  }
  const ambiguous: MentionResult['ambiguous'] = []
  for (const [first, list] of firstNames) {
    if (!hay.includes(` ${first} `)) continue
    if (list.some((m) => matched.has(m.personId))) continue
    if (list.length === 1) matched.set(list[0]!.personId, list[0]!)
    else ambiguous.push({ token: first, candidates: list })
  }
  return { matched: [...matched.values()], ambiguous }
}

// ---------------------------------------------------------------------------------------------
// The block that goes into prompts
// ---------------------------------------------------------------------------------------------

function memberLine(chart: OrgChart, m: OrgMember, byId: Map<string, OrgMember>, withRelation: boolean): string {
  const bits: string[] = [m.name]
  if (m.aliases.length) bits.push(`(aka ${m.aliases.join(', ')})`)
  bits.push(`— ${m.title || 'תפקיד לא ידוע'}`)
  if (withRelation) {
    const rel = relationToSelf(chart, m.personId)
    if (rel && rel !== 'self') bits.push(`| ${RELATION_HE[rel]}`)
  }
  const mgr = m.managerId ? byId.get(m.managerId) : null
  if (mgr) bits.push(`| מדווח ל-${mgr.name}`)
  if (m.location && m.location !== 'Israel') bits.push(`| ${m.location}`)
  if (m.employmentType === 'contractor') bits.push('| קבלן')
  if (m.stakeholderNotes) bits.push(`| דגש אישי: ${m.stakeholderNotes}`)
  return `- ${bits.join(' ')}`
}

const MAX_ROSTER_MEMBERS = 140

export function renderOrgContext(chart: OrgChart, text?: string | null): string {
  if (chart.members.length === 0) return ''
  const byId = new Map(chart.members.map((m) => [m.personId, m]))
  const lines: string[] = [
    `## Org chart — ${chart.worldName}`,
    `Applies ONLY to ${chart.worldName} matters. Use it to understand who people are: role, seniority, who reports to whom, and how each relates to Alpir. Do not invent titles; "תפקיד לא ידוע" means the role is not known. People may be called by nicknames (aka) or first names — map them to the person here, and if a first name fits several people, say it is ambiguous instead of choosing.`,
  ]

  if (chart.selfId) {
    const up = chainUp(byId, chart.selfId).map((id) => byId.get(id)!).filter(Boolean)
    const reports = chart.members.filter((m) => m.managerId === chart.selfId)
    const me = byId.get(chart.selfId)!
    const peers = chart.members.filter((m) => m.managerId && m.managerId === me.managerId && m.personId !== chart.selfId)
    lines.push('', '### Alpir in the org')
    if (up.length) lines.push(`Reporting line upward: ${up.map((m) => `${m.name}${m.title ? ` (${m.title})` : ''}`).join(' ← ')}`)
    if (peers.length) lines.push(`Peers (same manager): ${peers.map((m) => m.name).join(', ')}`)
    if (reports.length) lines.push(`Direct reports: ${reports.map((m) => m.name).join(', ')}`)
  }

  if (text) {
    const { matched, ambiguous } = findMentions(chart, text)
    if (matched.length) {
      lines.push('', '### People in this conversation')
      for (const m of matched.slice(0, 12)) {
        lines.push(memberLine(chart, m, byId, true))
        const reports = chart.members.filter((r) => r.managerId === m.personId)
        if (reports.length) lines.push(`  מנהל של ${reports.length}: ${reports.slice(0, 8).map((r) => r.name).join(', ')}${reports.length > 8 ? '…' : ''}`)
      }
    }
    for (const a of ambiguous.slice(0, 4)) {
      lines.push(`- שם פרטי דו-משמעי "${a.token}": ${a.candidates.map((c) => c.name).join(' / ')}`)
    }
  }

  if (chart.members.length <= MAX_ROSTER_MEMBERS) {
    lines.push('', '### Who reports to whom')
    const mgrs = chart.members.filter((m) => chart.members.some((r) => r.managerId === m.personId))
    for (const mgr of mgrs) {
      const reps = chart.members.filter((r) => r.managerId === mgr.personId)
      const tag = mgr.title ? ` [${mgr.title}]` : ''
      const alias = mgr.aliases.length ? ` (aka ${mgr.aliases.join(', ')})` : ''
      lines.push(`- ${mgr.name}${alias}${tag}: ${reps.map((r) => (r.employmentType === 'contractor' ? `${r.name} (קבלן)` : r.name)).join(', ')}`)
    }
  }
  return lines.join('\n')
}

/**
 * Prompt block for a conversation. `workspaceId` is the item's world/workspace when known:
 * a hint to a world without a chart yields nothing (no Dragontail facts in DAZ or personal
 * threads). With no hint every loaded chart is included, each labelled with its own world.
 */
export async function buildOrgContext(
  db: Db,
  opts: {
    workspaceId?: string | null
    text?: string | null
    /** With no world hint, include a chart only when the text actually mentions one of its people. */
    requireMention?: boolean
  } = {},
): Promise<string> {
  let hintedWorld: string | null | undefined
  if (opts.workspaceId) {
    const [w] = await db.select({ id: workspaces.id, parentId: workspaces.parentId }).from(workspaces).where(eq(workspaces.id, opts.workspaceId)).limit(1)
    hintedWorld = w ? w.parentId ?? w.id : null
  }
  const worlds = await listOrgWorlds(db)
  const chosen = hintedWorld ? worlds.filter((w) => w.id === hintedWorld) : worlds
  const blocks: string[] = []
  for (const w of chosen) {
    const chart = await loadOrgChart(db, w.id)
    if (!chart) continue
    if (opts.requireMention && !hintedWorld) {
      const hit = findMentions(chart, opts.text ?? '')
      if (hit.matched.length === 0 && hit.ambiguous.length === 0) continue
    }
    blocks.push(renderOrgContext(chart, opts.text))
  }
  return blocks.filter(Boolean).join('\n\n')
}

/** Markdown mirror for `B_Brain/` — the DB stays the source of truth. */
export function renderOrgMarkdown(chart: OrgChart): string {
  const byId = new Map(chart.members.map((m) => [m.personId, m]))
  const roots = chart.members.filter((m) => !m.managerId || !byId.has(m.managerId))
  const out: string[] = [
    `# Org chart — ${chart.worldName}`,
    '',
    '> Generated from the AK System database. Do not edit by hand — edit in the app (Settings → Workspaces).',
    '',
    `Applies only to ${chart.worldName}. Total members: ${chart.members.length}.`,
    '',
    '## Tree',
  ]
  const walk = (m: OrgMember, depth: number, seen: Set<string>) => {
    if (seen.has(m.personId)) return
    seen.add(m.personId)
    const extra = [m.title, m.location && m.location !== 'Israel' ? m.location : null, m.employmentType === 'contractor' ? 'contractor' : null]
      .filter(Boolean)
      .join(', ')
    const alias = m.aliases.length ? ` (aka ${m.aliases.join(', ')})` : ''
    out.push(`${'  '.repeat(depth)}- ${m.name}${alias}${extra ? ` — ${extra}` : ''}${m.stakeholderNotes ? ` — note: ${m.stakeholderNotes}` : ''}`)
    for (const r of chart.members.filter((x) => x.managerId === m.personId)) walk(r, depth + 1, seen)
  }
  const seen = new Set<string>()
  for (const r of roots) walk(r, 0, seen)
  return out.join('\n') + '\n'
}

/** Best-effort write of the markdown mirror into `B_Brain/`; never throws (prod containers may be read-only). */
export async function writeOrgMarkdown(db: Db, worldId: string): Promise<string | null> {
  try {
    const chart = await loadOrgChart(db, worldId)
    if (!chart || chart.members.length === 0) return null
    const { promises: fs } = await import('node:fs')
    const path = await import('node:path')
    const root = process.env.ABC_ROOT
      ? path.resolve(process.cwd(), process.env.ABC_ROOT)
      : path.resolve(process.cwd(), process.cwd().endsWith(path.join('apps', 'web')) ? '../..' : '.')
    const slug = chart.worldName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'world'
    const file = path.join(root, 'B_Brain', `${slug}_org_chart.md`)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, renderOrgMarkdown(chart), 'utf8')
    return file
  } catch {
    return null
  }
}

/**
 * Prompt-ready org block for a summary/analysis. Own database handle, never throws: a missing
 * chart or a DB hiccup must not break a summary. Returns '' or a block that starts with a blank line.
 */
export async function orgPromptBlock(
  text: string,
  opts: { workspaceId?: string | null; requireMention?: boolean } = {},
): Promise<string> {
  try {
    const block = await buildOrgContext(getDb(), { text, workspaceId: opts.workspaceId, requireMention: opts.requireMention ?? true })
    return block ? `\n\n${block}\n` : ''
  } catch {
    return ''
  }
}

/** One line per attendee found in a chart, for meeting prep. */
export async function orgLinesForPeople(db: Db, personIds: string[], workspaceId?: string | null): Promise<string[]> {
  if (personIds.length === 0) return []
  const block = await Promise.all(
    (await listOrgWorlds(db))
      .map(async (w) => ({ w, chart: await loadOrgChart(db, w.id) })),
  )
  let hinted: string | null = null
  if (workspaceId) {
    const [ws] = await db.select({ id: workspaces.id, parentId: workspaces.parentId }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
    hinted = ws ? ws.parentId ?? ws.id : null
  }
  const lines: string[] = []
  for (const { w, chart } of block) {
    if (!chart || (workspaceId && w.id !== hinted)) continue
    const byId = new Map(chart.members.map((m) => [m.personId, m]))
    for (const id of personIds) {
      const m = byId.get(id)
      if (!m || id === chart.selfId) continue
      const rel = relationToSelf(chart, id)
      const mgr = m.managerId ? byId.get(m.managerId) : null
      const bits = [`${m.name} (${w.name}): ${m.title || 'תפקיד לא ידוע'}`]
      if (rel) bits.push(RELATION_HE[rel])
      if (mgr) bits.push(`מדווח ל-${mgr.name}`)
      if (m.stakeholderNotes) bits.push(`דגש: ${m.stakeholderNotes}`)
      lines.push(bits.join(' · '))
    }
  }
  return lines
}
