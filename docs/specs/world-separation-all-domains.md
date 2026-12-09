# Spec: World separation in every domain (DAZ / Dragontail / Alpir Consulting)

> **Slug:** `world-separation-all-domains`
> **Stack:** next-trpc-monorepo
> **Status:** Draft — awaiting approval
> **Owner:** pm-agent
> **Created:** 2026-12-08
> **Builds on:** `worlds-and-workspaces`, `world-division-visible`, `world-membership-vs-notion-target`, `slack-channel-project-link`

## Problem

Alpir works across three worlds: **DAZ** (`ws_daz`), **Dragontail** (`ws_dragontail`) and
**Alpir Consulting** (`ws_alpir_consulting`). The model and the header switcher already exist,
but the separation covers only part of the product.

### What already works (verified in code)

- `projects.workspaceId`, `tasks.workspaceId`, `meetings.workspaceId`, `meeting_series.workspaceId`,
  and `person_workspaces` (many-to-many) exist.
- The header `WorldSwitcher` stores `ak.worldFilter` and drives `/`, `/tasks`, `/meetings`,
  `/projects` and `/people` through `useWorldFilter()`.
- `/projects` filters through `projects.list({ workspaceId })`, with unassigned projects shown
  in a separate group.
- `TaskModal` has a world picker. Its default comes from the explicit prop, then the meeting,
  then the default project's world.

### Gaps

Nothing below has a world, so it cannot be separated or filtered:

| Domain | Today |
|---|---|
| Commitments | no world and no project |
| Slack channels | no world and no project (see `slack-channel-project-link`) |
| WhatsApp groups | no world |
| Reading list, feeds | no world |
| Notifications | no world |
| Facts, memories, Hugo instructions | no world |
| Finance (trades, VAT, expenses) | no world |
| Calendar connections (Google accounts) | no world |
| Chat and agent threads | no world, so Hugo answers across all worlds |
| Dashboard widgets other than tasks and meetings | unfiltered |

Other gaps in the existing flows:

1. A task created without a project or a meeting falls back to no world.
2. The world picker in `TaskModal` does not warn when the chosen project belongs to a
   different world than the one selected.
3. The projects filter exists only as the global header control. There is no visible control
   on `/projects` itself.
4. Changing a project's world does not move its tasks and meetings. Nothing reports the mismatch.

## Principle: worlds label, they do not wall

Alpir lives across all three worlds, and Hugo has to understand the events of his life, not
three separate lives. A world is a label used to narrow lists and to keep a topic-matched item
from the wrong world out of a meeting prep. It is never a barrier for Hugo or the harness:

- By default Hugo and the harness see every world and can connect them (for example a DAZ
  commitment that affects a Dragontail meeting).
- An explicit link, such as a project, a series or a linked Slack channel, always passes,
  whatever the world.
- Scoping to one world happens only on request: a filter in the UI, or a world named in the
  message.

## Goal

Every item Alpir creates or receives belongs to at most one world, and every list or summary
can be narrowed to one world. The default stays «הכל».

## User stories

- As Alpir, when I create a task I pick the world, or it is filled from the project, meeting
  or current filter. I can see that this happened.
- As Alpir, on `/projects` I see which world filter is active and can change it without
  leaving the page.
- As Alpir, I can filter commitments, Slack channels, WhatsApp groups, the reading list and
  notifications by world, as I already can for tasks.
- As Alpir, Hugo's briefings and answers can be scoped to one world («מה קורה ב-DAZ»).
- As Alpir, when a task's world and its project's world disagree, I am told and can fix it
  in one tap.

## Acceptance criteria

### Phase 1 — creation and projects (small, no schema change)

1. When the header filter is set to a world and the user opens `TaskModal` without a project,
   meeting or explicit prop, the world defaults to the active filter.
2. Choosing a project in `TaskModal` sets the world to the project's world, unless the user
   already chose one manually in this session. A mismatch shows an inline hint with a one-tap
   «עדכן לעולם של הפרויקט».
3. `/projects` shows a chip row «הכל · DAZ · Dragontail · Alpir Consulting» bound to the same
   `useWorldFilter()` state. Selecting a chip updates the header switcher and all other pages.
4. Changing a project's world offers «העבר גם X משימות ו-Y פגישות» (opt-in, default off).
5. The same default-from-filter rule applies to new meetings and new projects.

### Phase 2 — channels that bring items in

6. `slack_channels`, `whatsapp_groups`, `commitments`, `reading_list_items`, `notifications`
   and `feed_sources` get a nullable `workspace_id` (`SET NULL`).
7. A Slack channel's world is its project's world when a project is linked, otherwise its own
   `workspace_id`. A commitment inherits from its source channel or group, then from its
   project. A reading-list item takes the active filter at creation.
8. The list pages for commitments, reading list and notifications use `useWorldFilter()` and
   show the unassigned group like `/projects` does.
9. `/settings/slack` and the WhatsApp groups settings show a world select per row.

### Phase 3 — Hugo, harness and the rest

10. Harness context nodes carry `workspaceId`. `detectProjectGoneQuiet` and the other
    detectors accept an optional world and report per world.
11. Hugo conversations accept a world scope: an explicit mention in the message, or the
    active filter in the web chat. Briefings (morning, pre-meeting) group by world.
12. Facts, memories, finance records and calendar connections get a world only where the
    separation is useful; see open question 2.

### All phases

13. Items with no world are never hidden by a world filter. They appear under «לא משויך».
14. A sub-workspace filter includes its parent world's items when the parent is selected
    (`expandWorkspaceFilter`).
15. Vitest covers each changed router and the default and mismatch rules. A Playwright flow
    covers: set filter to DAZ → create task → world is DAZ → `/projects` chip changes the header.

## Data model changes

Phase 1: none.

Phase 2 (each in `schema.pg.ts`, `schema.ts`, and the SQLite bootstrap in
`packages/database/src/index.ts`):

```ts
workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
// + index idx_<table>_workspace_id
```

on `slack_channels`, `whatsapp_groups`, `commitments`, `reading_list_items`, `notifications`,
`feed_sources`. Prod is SQLite, so the bootstrap `ALTER TABLE` statements apply the change on
first start. No backfill of existing rows is automatic. Inheritance rules (7) run for new rows,
and a one-time «שייך אוטומטית» action in settings fills old ones on request.

## tRPC API

- `projects.update`: new optional `moveItems: boolean` when `workspaceId` changes.
- `tasks.create`, `meetings.create`: no signature change; defaulting is client-side plus a
  server fallback via `resolveWorldForItem(db, { projectId, meetingId, explicit })` in a new
  `services/world-resolution.ts`.
- `commitments.list`, `readingList.list`, `notifications.list`, `slack.listChannels`,
  `whatsapp.listGroups`: add optional `workspaceId` filter using `expandWorkspaceFilter`.
- Harness and Hugo: optional `workspaceId` scope parameter.

## UI surface

- `TaskModal.tsx`: default-from-filter, mismatch hint.
- `projects/page.tsx`: chip row bound to `useWorldFilter()`.
- List pages in phase 2 reuse `WorldBadge` and `splitByWorld`.
- RTL, dark theme, `.btn`, `.input`, `.card`. Chips are at least 44px on mobile.

## Out of scope

- Many-to-many world membership for tasks, projects and meetings. An item has one world.
  People stay many-to-many through `person_workspaces`.
- Per-world permissions or separate logins.
- Moving data between Notion workspaces. Sub-world and `syncToNotion` stay as designed in
  `world-membership-vs-notion-target`.
- The mobile app UI, which gets a follow-up spec after the web phases.

## Open questions

1. Is a visible chip row on `/projects` wanted in addition to the header switcher? The earlier
   spec removed page-local filters to avoid two controls. This spec keeps one state with two
   entry points.
2. Which of finance, facts, memories and calendar connections need a world? Finance may map
   one-to-one to a single world.
3. Hugo's default scope is all worlds (see the principle). Should the active UI filter narrow the
   web chat, or only a world named in the message?
4. Should phase 1 ship first, on its own, before any schema change?
