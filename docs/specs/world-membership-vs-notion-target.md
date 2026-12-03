# World membership vs. Notion sync target

> **Slug:** `world-membership-vs-notion-target`
> **Status:** Draft — awaiting approval
> **Last Updated:** 2026-12-03
> **Builds on:** `worlds-and-workspaces`, `notion-workspace-mapping`, `notion-task-create-push`

## Goal

Today one column answers two different questions. `tasks.workspace_id` means both "which world does this belong to" and "which Notion database should it be pushed to". So picking "DAZ – Management" to file a task also silently creates it in Notion, and a task cannot belong to DAZ without being pushed to a specific board.

Separate the two:

1. **Membership (שיוך לעולם)** — every item belongs to a **world** only (DAZ, Dragontail, Alpir Consulting, פרטי). Never to a sub-world.
2. **Notion target (יעד סנכרון)** — a **sub-world** (e.g. `DAZ – Management`, `DAZ – Engineering`) is not a place items live in. It is a Notion destination: a named bucket that owns one or more Notion databases. For each task Alpir decides whether to push it to one of the world's destinations or keep it only in ARO.
3. **One-way by construction.** Notion → ARO always: whatever exists in Notion appears in ARO, filed under the right world. ARO → Notion only by choice. A task created in ARO and not pushed stays local forever.

## Model

```
World  (workspaces row, parent_id = NULL)          ← what items belong to
 ├─ Notion databases directly on the world          ← allowed (Dragontail today)
 └─ Sub-world (workspaces row, parent_id = world)   ← Notion destination only
      └─ Notion databases (workspace_notion_databases, unchanged)
```

| Concept | Column | Meaning |
|---|---|---|
| Belongs to | `tasks.workspace_id` | Always a world id (`parent_id IS NULL`). |
| Sub-world | `tasks.sub_world_id` (new) | Optional. The sub-world (Management / Engineering) the task is tagged with. Kept even when the task is local-only. If null and the world holds databases directly, the world itself is the destination. |
| Sync to Notion | `tasks.sync_to_notion` (new, bool) | When true, the task lives in the Notion database of its sub-world (or world). When false it stays ARO-only. |
| Push by default | `workspaces.push_default` (new) | On a sub-world or a world: when a new task gets this sub-world, the sync switch starts on. Set in settings. |

`tasks.notion_db` / `notion_page_id` stay as they are and record the concrete database/page.

The sub-world keeps its existing role of grouping databases. The only change in meaning is that nothing is *filed* under it any more.

## User stories

- As Alpir, I file a task under **DAZ** and then choose where it goes: *Management board*, *Engineering board*, or *ARO only*.
- As Alpir, I set in settings that DAZ tasks default to *Management* (or to *ARO only*), and override it per task.
- As Alpir, I see every task that exists in Notion in ARO, under its world, with a small badge showing which board it lives in.
- As Alpir, a task I create for פרטי or Alpir Consulting is never pushed anywhere unless I choose.
- As Alpir, I can still filter "DAZ" and see Management and Engineering tasks together, since both belong to the DAZ world.

## Acceptance criteria

### Membership is world-level only
- [ ] World pickers (task modal, project, meeting, series, person) list **worlds only**. Sub-worlds do not appear in them.
- [ ] Server rejects `workspaceId` on tasks/projects/meetings/series if it points at a sub-world (Hebrew error), except via the normalization below.
- [ ] Notion pull sets `tasks.workspace_id` to the **world** of the database's workspace (the workspace itself if it is a world), `tasks.sub_world_id` to the sub-world the database is linked to, and `sync_to_notion` = true.

### Notion target on a task
- [ ] `tasks.sub_world_id` is nullable and must be a sub-world of the task's world.
- [ ] Task modal: choose a world, then an optional sub-world (picker of that world's sub-worlds), then a "סנכרן ל-Notion" switch. The switch shows only when the chosen sub-world (or the world, if it holds databases directly) has a linked database. Its initial value is that destination's `push_default`.
- [ ] Creating a task pushes to Notion **only** when the switch is on. Off → no Notion API call, `notionSync = null`, but the sub-world tag is kept.
- [ ] Turning the switch on for an existing local task pushes it (creates the page, attaches `notion_page_id`, flips `source` to `notion`).
- [ ] A task already synced to Notion cannot change sub-world (moving a page between databases is out of scope); sub-world and switch are read-only with a hint. Changing its world is allowed and does not touch Notion.
- [ ] A failed push leaves the task local, with the existing "המשימה נשמרה, אבל לא נוצרה ב-Notion" notice.

### Defaults
- [ ] Settings → עולמות: each world and sub-world that has linked databases shows a "דחוף משימות חדשות לכאן כברירת מחדל" toggle (`push_default`). At most one default destination per world (turning one on turns the others in that world off).
- [ ] The creating UI never pushes silently: the sync switch always shows its current value before save.

### Pull is unchanged in intent
- [ ] Every Notion page in a linked database is still synced into ARO. Local-only tasks (`sync_to_notion = false`) are never pruned or touched by the pull.
- [ ] Task rows show a world badge, plus the board name as a suffix when `sub_world_id` is set ("DAZ · Management").

### Normalizing existing data
- [ ] Today some tasks and databases sit directly under what should be sub-worlds ("DAZ - Engineering Tasks" as a peer). A settings action "נרמל" on a world (previewed with counts, one transaction): for every task/project/meeting/series whose `workspace_id` is one of the world's sub-worlds, set `workspace_id` = the world and `sub_world_id` = the old sub-world; for tasks that have a `notion_page_id`, also `sync_to_notion` = true. Nothing runs automatically at deploy.
- [ ] Rollout default: for every workspace that already has a linked database, `push_default` is set to `true` once at migration, so existing behaviour (push on create) does not silently change for current users of the app. Alpir then turns it off where he wants.

## Data model

Both `schema.pg.ts` (source of truth) and `schema.ts`, plus the SQLite bootstrap block in `packages/database/src/index.ts`.

| Change | Type |
|---|---|
| `tasks.sub_world_id` | text, nullable, FK → workspaces.id ON DELETE set null, index |
| `tasks.sync_to_notion` | boolean, not null, default false (backfill true where `notion_page_id` is set) |
| `workspaces.push_default` | boolean, not null, default false |

Meetings and projects get no target column in this spec (see Out of scope).

## tRPC API

- `tasks.create` / `tasks.update`: input gains `subWorldId?: string | null` and `syncToNotion?: boolean`. `create` pushes only if `syncToNotion` is true and a destination exists. `update` pushes a local task when `syncToNotion` goes from false to true.
- `tasks.list` etc.: no change to filtering. `expandWorkspaceFilter` keeps working because membership is the world.
- `workspaces.update`: input gains `pushDefault?: boolean` with the one-per-world rule.
- `workspaces.destinationsForWorld({ worldId })` → destinations with name, linked database names, `pushDefault`. Feeds the sub-world picker and switch.
- `workspaces.normalizePreview({ worldId })` / `normalize({ worldId })`.
- Server-side validator `assertWorldId(db, id)` used by every setter that takes a `workspaceId`.
- Notion sync service: replace `resolveWorkspaceNotionTarget(workspaceId)` usage in create with a target resolved from `subWorldId` (else the world).

## UI surface

- `TaskModal` / `QuickAddTaskModal`: world picker (worlds only), sub-world picker, and a "סנכרן ל-Notion" switch. RTL, dark theme, existing `.input` / `.filter-chip` classes. Same hint as today: "המשימה תיווצר גם ב-Notion ({board})" when the switch is on.
- Settings → `/settings/workspaces`: sub-worlds relabelled "יעד סנכרון"; each shows its databases and the default toggle; "נרמל" button on worlds that still have items filed under sub-worlds.
- Badges: `WorldBadge` shows "DAZ · Management" using `sub_world_id`.
- Mobile task screen: same sub-world picker and switch, mirroring the existing Notion hint.

## Additional UI changes (same release)

### A. Task origin (מקור המשימה)
Origin is derivable today with no migration: `commitments.task_id` links an accepted commitment to its task and carries `source` (`whatsapp_dm | whatsapp_group | meeting_analysis | email | voice`) plus `source_chat_name`/`source_snippet`; `tasks.meeting_id` links a meeting; `tasks.source` is `notion | manual`.
- [ ] New helper `resolveTaskOrigin(task)` returns `{ kind, label, href? }` with precedence: commitment → meeting → notion → manual. Kinds: `slack`, `whatsapp`, `meeting`, `email`, `voice`, `notion`, `manual`. Label examples: "וואטסאפ · קבוצת X", "פגישה · <title>" (links to the meeting), "Slack · #channel", "Notion · Management".
- [ ] Slack is not yet a commitment source value; add `slack` to the commitments `source` set where Slack capture creates them (verify what Slack capture writes today before implementing).
- [ ] Task rows (`/tasks`, dashboard, mobile) show a small origin chip with icon; the task modal shows the full origin plus the source quote (`source_snippet`) and a link to the originating meeting/chat when available.
- [ ] `tasks.list` returns `origin` per row via one joined query (no N+1).

### B. Full task title, wrapped
- `/tasks` already wraps (`overflow-wrap: anywhere`). The cut-off titles are on the **dashboard**: `.dashboard-open-task__title` uses `white-space: nowrap` + ellipsis on ≥1024px, and `app/page.tsx:627` uses `truncate`.
- [ ] Replace both with wrapping (no ellipsis, no line clamp) so the whole title is always readable. Audit the remaining task-title renders (meeting page task list, person context, commitments) and apply the same rule.

### C. Progress updates on a task (עדכון התקדמות) — proposal
Tasks have no notes field today. Proposal: an append-only log, so "דיברתי עם X והוא יעבוד על זה" keeps its date and history instead of overwriting.
- New table `task_updates` (`id`, `task_id` FK cascade, `body` text, `created_at`), index on `task_id`.
- Task modal: an "עדכונים" section with a text box + "הוסף" and the list newest-first with dates. Edit/delete own entry.
- Task row: the latest update appears as one muted line under the title (wrapped), so you see where it stands without opening the task.
- API: `tasks.addUpdate`, `tasks.updateUpdate`, `tasks.deleteUpdate`; `tasks.list` returns `lastUpdate` per row.
- Local only: updates are never pushed to Notion (out of scope; could become a Notion comment later).
- Hugo/briefings can read the latest update.

### D. Hugo and the Harness know the new model
- [ ] Hugo's `create_task` accepts `world`, `subWorld` (names) and `syncToNotion`; an unknown name returns an error listing the valid ones. A new tool `add_task_update` appends a progress note by title match.
- [ ] Hugo's `get_open_tasks` / `get_overdue_tasks` return `world`, `subWorld`, `inNotion`, `originLabel` and `lastUpdateNote` per task.
- [ ] `taskHarnessFields(db, ids)` (new service) gives the Harness the same facts; it is attached to project context open tasks and topic context tasks.
- [ ] The `promise_task_stalled` detector treats a progress update as activity (`addUpdate` bumps `tasks.updatedAt`) and shows the latest note in the insight body.
- [ ] `A_Agents/01_Hugo_orchestrator.md` documents the semantics (membership vs. destination, `inNotion`, origin, notes).

### Deviations from the first draft
- A sub-world passed as `workspaceId` is **lifted** (parent → world, sub-world → `subWorldId`) instead of rejected, so the mobile app and older clients keep working while their pickers move to worlds-only.
- Slack is already a commitment source (`slack_channel`); nothing to add there.
- Omitted `syncToNotion` on create means "the destination's `push_default`", so clients that don't send the switch keep today's behaviour.

## Out of scope

- Meetings, projects, people and series pushing to Notion. They get membership only (world-level). Meetings already pull from Notion and use the existing writeback; adding a per-item push choice is a follow-up using the same column pattern.
- Moving an already-synced page between boards.
- Pushing to more than one board at once.
- Priority/assignee push changes (unchanged from `notion-task-create-push`).

## Open questions

1. Should a world that holds databases directly (Dragontail) be offered as its own destination when no sub-world is picked, labelled "Dragontail (ראשי)"? Spec assumes yes.
2. Is "at most one default destination per world" enough, or do you want the default per task type/project?
