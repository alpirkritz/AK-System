# Org Chart & Stakeholder Understanding

> **Slug:** `org-chart-stakeholders`
> **Status:** Implemented (nickname UI reuses the existing aliases editor)
> **Last Updated:** 2026-12-02

## Goal

Load the Dragontail org chart (`org-chart (1).xlsx`: 89 rows — name, supervisor, location, FTE/contractor, title) into AK System so Hugo and **every** generated summary understand who each person is relative to Alpir: who they report to, who reports to them, how far up the chain they sit, which country/employment type, and any personal emphasis Alpir adds. The chart is scoped to the Dragontail world only; the design must also hold other worlds' charts (e.g. DAZ) and people who belong to more than one world.

Builds on: [`contact-relationship-graph`](contact-relationship-graph.md) (people identity), existing `workspaces` (worlds) + `person_workspaces` (already has `relationshipType` and `reportsToPersonId` per world), `harness-context.ts`, [`hugo-memory`](hugo-memory.md).

## What the chart tells us (from the file)

- Chain above Alpir: **Alpir Kritzler → David Kotin → Itzik Bachar → Dave Blankenship** (top of the tree). Alpir has one direct report (Shani Asaraf). Alpir's peers are Kotin's other reports (Ferenz Jordan, Lazarov Haim, Perez Dor, Poliak Aviel, Zamir Tal, Jaber Ehab).
- Three more roots without a supervisor: Sam Tiefermann (+ Eden Matan, Asaf Peled subtrees), Lauren Goss (+ Miri Blima), and Dave himself. Their link to Dave/Itzik is not in the file.
- Look-alike names: Cohen Itai / Cohen Lia, Bachar Itzik / Bachar Tal, Peled Asaf / Peled Nevo. First-name-only mentions need disambiguation.
- 10 contractors, 4 rows with blank location/type, 8 countries. The **Title column is empty**; Alpir will fill titles.

## User Stories

- As the owner, I want Hugo to know that "David" is my direct manager and "Itzik" is his manager, so priorities, tone and escalation advice fit the real hierarchy.
- As the owner, I want a meeting summary or voice recording that mentions Dragontail people to label each with role, reporting line and relation to me (manager / peer / report / cross-org), so action items and commitments land on the right level.
- As the owner, I want WhatsApp, Slack and email summaries to flag when a message is from or about someone senior (skip-level, VP) or from another org branch.
- As the owner, I want to add a personal note per person ("pushes back on deadlines", "prefers short updates") that Hugo uses.
- As the owner, I want a second chart (DAZ) later without code changes, and a person present in both worlds to carry a separate title/reporting line in each.
- As the owner, I want Dragontail org knowledge never to leak into DAZ, personal or Alpir-Consulting conversations.

## Acceptance Criteria

### Data
- [ ] `person_workspaces` gains nullable `title`, `location`, `employmentType` (`fte` | `contractor`), `stakeholderNotes` in **both** `schema.pg.ts` and `schema.ts`, plus SQLite bootstrap in `packages/database/src/index.ts`. Existing `reportsToPersonId` is the chart edge; one row per (person, world) so multi-world people work.
- [ ] No new table is needed; the Dragontail chart is the `person_workspaces` rows of the Dragontail world (kind `employer`).
- [ ] Importer `importOrgChart(db, { worldId, rows })`: name matching normalizes "Last, First" ↔ "First Last" and Hebrew/English aliases already on `people`; unmatched names create `people` rows with `status='unconfirmed'`, `source='org_chart'`; never merges two confirmed people; idempotent (re-import updates, never duplicates); reports an unmatched/ambiguous list instead of guessing.
- [ ] Import from the xlsx via a settings action (upload) and a CLI script; the xlsx itself is not committed.

### Context service
- [ ] New `packages/api/src/services/org-context.ts`:
  - `resolveOrgWorld(db, signals)` — returns the world for a meeting (via its workspace/project/series), a recording, a chat or a message source; null when it is not Dragontail-attributable.
  - `buildOrgContext(db, { worldId, mentionedPersonIds?, mentionedNames? })` — returns a compact Hebrew block: Alpir's position (manager, skip-level, chain to the top, peers, reports); for each mentioned person: title, manager, relation to Alpir, location, FTE/contractor, direct-report count, `stakeholderNotes`; plus the leadership spine (chain above Alpir) every time. Ambiguous first names are listed with all candidates rather than resolved silently.
  - Output capped (about 1.5k tokens); mentioned people first, then spine.
- [ ] Relation labels are computed from the tree: `manager`, `skip-level`, `top-of-org`, `peer`, `direct report`, `indirect report`, `other branch`, `contractor`.
- [ ] Block carries explicit prompt guidance: use the org facts only for roles, seniority and reporting; do not invent titles; say "role unknown" when the title is empty.

### Injection points (all behind `resolveOrgWorld`; no block when world is not Dragontail)
- [ ] Hugo: `apps/web/src/lib/gemini-agent-engine.ts` system context and `conversation-engine.ts`.
- [ ] Meeting analysis (`apps/web/src/app/api/analyze/route.ts`), voice transcription/analysis (`services/voice.ts`, `voice-diarization.ts`).
- [ ] WhatsApp group/DM summaries (`services/whatsapp-insights.ts`, `whatsapp-dm.ts`, `whatsapp-cluster-run.ts`), Slack capture (`services/slack-capture.ts`), email analysis.
- [ ] Morning briefing and meeting prep (`services/meeting-prep-context.ts` — extend `people[]` with title/relation; pre-meeting briefing).
- [ ] A person who is in two worlds gets the Dragontail lines only when the item resolves to Dragontail.

### Markdown mirror
- [ ] Generated `B_Brain/dragontail_org_chart.md` (tree + table of title, location, type, notes) so ABC agent cards can read it. DB is the source of truth; the file is regenerated on import and on edit, header says "generated — do not edit by hand". Agent cards that read `B_Brain` reference it.

### UI (`apps/web`, RTL, dark theme, `.btn`/`.card`/`.input`)
- [ ] `/settings/workspaces`: per-world "ייבוא Org Chart" (upload) with a result summary (created / updated / unmatched / ambiguous).
- [ ] Person drawer: edit title, location, employment type and personal notes for the active world; show manager and direct reports.
- [ ] A simple org-tree view per world (collapsible), read-only first version.

## Data model changes

`person_workspaces`: `title text`, `location text`, `employment_type text`, `stakeholder_notes text` (all nullable). Mirrored in `schema.ts`. Postgres change applied manually in prod (as per repo convention).

## tRPC API shape

- `orgChart.import({ worldId, rows: { name, supervisor, location, type, title }[] })` → `{ created, updated, unmatched[], ambiguous[] }`
- `orgChart.tree({ worldId })` → nested nodes
- `orgChart.updateMember({ personId, worldId, title?, location?, employmentType?, stakeholderNotes?, reportsToPersonId? })`
- `orgChart.exportMarkdown({ worldId })` (also called after import/update)

## Tests

- Vitest: name normalization and ambiguity, import idempotency, relation labels for Alpir's chain, multi-world person, no leak outside the Dragontail world, empty-title wording, context size cap.
- Playwright: import flow and editing a title in the drawer.

## Out of scope

- Auto-sync from an HR system, org-chart history/versioning, drawing a graphical chart, and the DAZ chart itself (supported by design, not loaded).
- Inferring titles automatically.

## Decisions (owner answers, 2026-12-02)

1. Sam Tiefermann, Lauren Goss and Dave Blankenship are ignored for now: the importer takes `rootName` and loads only the subtree under **Itzik Bachar** (Itzik ← top of the loaded chart; David Kotin above Alpir).
2. Missing people are created as `unconfirmed`, but every name is first matched against existing people by name, any alias, and cross-script consonant skeleton ("Dor Perez" ↔ "דור פרץ"), so nobody is duplicated. Ambiguous matches are reported, never guessed.
3. A person has many nicknames (`person_aliases`, origin `org_chart`): דוד, דוד קוטין, טינקו, Tinko, David Kotin are one person. Aliases resolve everywhere the app resolves names, and in prompts via the org block.
4. The always-included spine is Alpir's reporting line (David Kotin, Itzik Bachar). Dave is not loaded.
5. Dor Perez is the person in both Dragontail and DAZ: one `people` row, one `person_workspaces` row per world; org facts are per world.

Titles are filled by the owner in Settings → Workspaces → Org chart.
