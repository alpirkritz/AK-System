# Meeting tasks stay local — no silent Notion prune, linked from the action items

> **Slug:** `meeting-tasks-local-first`
> **Status:** Approved 2026-12-08 — implemented
> **Last Updated:** 2026-12-08
> **Builds on:** `commitment-task-linking`, `task-workspaces`, `notion-task-create-assignee-priority`

## Goal

Tasks created from a meeting vanish moments after creation, and the meeting keeps saying "משימה נוצרה" for a task that no longer exists. Alpir's rule: **the system is local-first; a task syncs with Notion only when he explicitly asked for that.** No sync job may delete a task that was created here.

## What was found (prod snapshot, 2026-12-08)

- Meeting `m_cal_1796299382801_t5btn`: the action items of Alpir and Tal were turned into tasks at 10:21:30 / 10:21:48 and are gone. Tal's commitment is `accepted` with `task_id` NULL. Only Jordan's task (`source='manual'`) survived.
- The server log shows `getAnalysis heal failed … FOREIGN KEY constraint failed` — an action item pointing at a deleted task.
- Across all meetings since October, ~78 action items still point at a task id that is not in `tasks` (Omri, Shani, Kathy, Valery, Tal, Alpir, ...). The same loss has been happening for weeks.
- The only code paths that delete tasks on the server are the Notion pull-sync prune (`notion-tasks-sync.ts`, every 10 min) and `tasks.delete` (mobile only). `tasks.create` pushes every task created in a workspace that has a linked Notion database, marks it `source='notion'`, and leaves the page unassigned when the assignee is not a Notion user; the next sync then treats it as "not mine" and prunes it. The exact deleting run is not logged, so this is the leading explanation, not a proof.

## User stories

1. As Alpir, a task I create from a meeting stays in the system until I delete it.
2. As Alpir, a task goes to Notion only if I turn that on for it.
3. As Alpir, clicking an action item in the meeting opens that task's modal.
4. As Alpir, I can see and recover tasks that were lost from earlier meetings.

## Acceptance criteria

1. **No automatic push.** `tasks.create` pushes to Notion only when the request carries `syncToNotion: true`. An omitted switch means local — the destination's `push_default` no longer decides (the 2026-11 backfill had switched it on for every world that has a Notion database, so it was never Alpir's choice). The existing "סנכרן ל-Notion" switch in `TaskModal` is unchanged and defaults to off; the meeting quick-add and `BatchTaskModal` omit the field, so they stay local.
2. **No prune of local tasks.** The pull-sync prune deletes only tasks whose id starts with `t_notion_` (created by the pull-sync itself). A task created in the app is never deleted by sync, whatever its `source` or assignee. When a local task has a Notion page, a failed assignee match only logs.
3. **Orphan links self-clear.** If an action item's `taskId` or a commitment's `task_id` points at a missing task, `linkAnalysisItems` drops the `taskId` (item shows "צור משימה" again) instead of failing with a FK error.
4. **Click opens the task.** In `ConversationAnalysis`, an action item with a `taskId` shows the "משימה נוצרה" badge as a button; clicking it opens `TaskModal` with `editingTaskId = item.taskId`. The title in the "פעולות שהוחלטו" list keeps working.
5. **Recovery.** `scripts/recover-meeting-tasks.mjs <db> --days 14` lists, per meeting, action items whose task is missing and recreates them as local (`source='manual'`, sync off) tasks with the item's content, owner `personId`, the meeting date as due date, and the meeting's project/world; it re-links the item and its commitment. Dry-run by default; `--apply` only after Alpir's go-ahead. Scope: the last two weeks.
6. Tests: Vitest for the prune rule (local task survives, `t_notion_` task is pruned when it leaves Notion), `tasks.create` without `syncToNotion` makes no Notion call, orphan-link clearing; Playwright for clicking an action item.

## Data model

None. (`source` stays; no column added in `schema.pg.ts` / `schema.ts`.)

## tRPC API

- `tasks.create` input: add optional `syncToNotion: boolean` (default `false`).
- `meetings.getAnalysis`: heal step clears dangling `taskId`s (no shape change).

## UI surface

- `TaskModal`: "סנכרן ל-Notion" switch (RTL, existing `.input`/toggle style), hidden for workspaces without a linked database.
- `ConversationAnalysis`: "משימה נוצרה" badge becomes a button that opens `TaskModal` in edit mode.

## Out of scope

- Changing how Notion → app import works for tasks that start in Notion.
- Mobile app UI.

## Open questions

None. Decided 2026-12-08: tasks already pushed keep their Notion page (they just stop being pruned); recovery covers the last two weeks only. Alpir never deletes tasks — he sets status "בוטל" — so a task disappearing is always a bug.
