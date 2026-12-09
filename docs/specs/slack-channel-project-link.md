# Spec: Slack Channel → Project Link

> **Slug:** `slack-channel-project-link`
> **Stack:** next-trpc-monorepo
> **Status:** Partly implemented (2026-12-08): criteria 1–11 and the raw-message part of 13. Channel digests (12, 12a stored digests, 14–16, 18) are not built yet.
> **Owner:** pm-agent
> **Created:** 2026-12-08

## Problem

A watched Slack channel such as `#algo-4` is not known to belong to the "Algo 4" project.
`slack_channels` has no project reference. In the harness, Slack messages enter as
`slack_signal` nodes labelled only with the channel name (`harness-context.ts`).

Consequences:

1. Project-level reasoning ignores Slack. `detectProjectGoneQuiet` (`harness-reasoner.ts`)
   counts only `meetings.projectId` and `tasks.projectId`, so a project that is active only
   in Slack looks quiet.
2. Summaries link a channel to a project only when the LLM guesses from the name. The guess
   is not persisted and fails on opaque names.
3. Commitments created from a channel (`source = 'slack_channel'`) and tasks derived from it
   get no project.

## Goal

Let the user bind a Slack channel to one project, and make every consumer of Slack signals
(harness context, reasoner, commitments, person/project context) use that binding.

## User stories

- As Alpir, in `/settings/slack` I assign each watched channel to a project (or none).
- As Alpir, I get a suggested project for unassigned channels based on name similarity, and
  I confirm or dismiss it. Nothing is assigned without my confirmation.
- As Alpir, a project with Slack activity is not reported as "gone quiet".
- As Alpir, a commitment extracted from `#algo-4` is attached to the Algo 4 project.
- As Alpir, the project page shows recent Slack activity from its linked channels.
- As Alpir, when something specific was said in `#algo-4`, Hugo turns it into an insight about
  the Algo 4 project, and my next Algo 4 meeting prep takes it into account, citing the message.
- As Alpir, I live across all worlds, so Hugo reads Slack, meetings, tasks and commitments of a
  project together, whichever world each came from.

## Acceptance criteria

1. `slack_channels.project_id` (nullable, FK `projects.id`, `ON DELETE SET NULL`) exists in
   both schemas and in the SQLite bootstrap.
2. `slack.updateChannel` accepts `projectId: string | null`. An unknown project id is
   rejected with `NOT_FOUND`. Existing callers that omit it are unchanged.
3. `slack.listChannels` returns `projectId` and `projectName`.
4. `slack.suggestChannelProjects` returns, for each enabled unassigned channel of kind
   `channel`, at most one suggestion `{ channelId, projectId, score }`. Matching is on
   normalized names (lowercase, strip `-`/`_`/spaces, Hebrew-safe) with a threshold. It never
   writes.
5. `/settings/slack` shows a project select per channel, plus a "suggested: X — confirm /
   dismiss" chip. Dismissals are stored (see data model) so they do not reappear.
6. In `harness-context.ts`, `slack_signal` nodes carry `attrs.projectId`. Where the project
   node exists in the context, an edge/reference links the signal to it.
7. `detectProjectGoneQuiet` also counts Slack messages in linked channels as motion, within
   the same recent and older bands. A project with only recent Slack activity is not quiet.
8. Commitments scanned from a linked channel (`slack-commitments` cron,
   `services/commitments.ts`) get the channel's `projectId`. Existing rows are not rewritten.
9. Changing a channel's project is not retroactive for stored `slack_messages`: the project is
   resolved at read time through the channel, so history follows the current binding.
10. DMs and group DMs (`kind != 'channel'`) cannot be assigned a project.
11. Tests: Vitest for the router changes, the suggestion matcher, and the reasoner change; one
    Playwright flow for assigning a channel in settings.

### Project signals reach meeting prep and Hugo

12. A **channel digest** is produced by the existing end-of-day Slack summary run (no new
    schedule, no new cron; to confirm which job that is, see open question 1). For each enabled
    channel linked to a project, it stores the decisions,
    open questions, blockers, risks and commitments from messages since the last digest, each
    with the ids of the messages it came from. It is stored, not recomputed on every read.
    Chatter with no signal produces no digest.
12a. Prep runs 15 minutes before the meeting, as configured today, and must add no LLM call of its
    own for Slack. Messages that arrived after the last digest (today, before the end-of-day run)
    are not summarized yet, so the bundle also carries those **raw** messages from the linked
    channels, capped and truncated, labelled «עדיין לא סוכם». The existing prep agent reads them
    with the rest of the bundle.
13. `meetingPrepBundle` (`services/meeting-prep-context.ts`) gets `projectSignals`. For a meeting
    with a project (its own `projectId`, or its series' project), it holds the digests from the
    project's linked channels since the previous meeting of that project (fallback: the last
    14 days), newest first, capped. `formatMeetingPrepBundle` renders them in a section
    «מה קרה בערוצי הפרויקט מאז הפגישה הקודמת», each line with channel, date and a Slack
    permalink. An empty section is left out.
14. Harness insights tied to a project are included in the prep bundle. Today only insights
    about the attendees are (`harnessInsights` filters by `personId`). Insights created from a
    linked channel's digest carry `projectId` and their source messages.
15. A Slack signal is never dropped from prep because of the meeting's world when it comes
    through an explicit project link. The world scoping from `d41a3c7` still applies to
    topic-matched items only.
16. Hugo's project answers and the daily and pre-meeting briefings read the same digests, so
    asking «מה קורה באלגו 4» returns Slack, meetings, tasks and commitments together.
17. If a digest or the Slack link is missing, prep still works as today. Nothing blocks on it.
18. Agent text that contradicts this is fixed in the same change:
    - `A_Agents/04_meeting_prep_herald.md` names the project Slack section as an input.
    - `A_Agents/03_morning_briefing.md` and `A_Agents/07_email_assistant.md` say «Slack is not
      connected — never reference it». That is no longer true and would make those agents ignore
      the digests.
    - The `get_slack_activity` tool description in `conversation-engine.ts` says Slack is the work
      channel (Dragontail). With channels assigned to projects in any world, it should say that
      a channel's world comes from its project, and stop treating all of Slack as one world.
19. Tests: a meeting linked to Algo 4 plus a linked channel with a decision message produces a
    prep bundle that contains that decision with its permalink. A channel in another project, or
    an unlinked channel, contributes nothing.

## Data model changes

`schema.pg.ts` (source of truth) and `schema.ts` (SQLite mirror):

```ts
// slack_channels
projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
/** JSON string[] of project ids the user dismissed as suggestions for this channel */
dismissedProjectIds: text('dismissed_project_ids').notNull().default('[]'),
```

Plus an index `idx_slack_channels_project_id`.

New table `slack_channel_digests` (both schemas and the SQLite bootstrap):

```ts
id, channelId, projectId (nullable, SET NULL),
fromTs, toTs,                       // message window, ms
signals: text  // JSON { decisions[], openQuestions[], blockers[], risks[], commitments[] }
sourceMessageIds: text  // JSON string[] of slack_messages ids
createdAt
```

Index on `(projectId, toTs)`. Digests keep the `projectId` they were made under, and reads
resolve the current binding through the channel (criterion 9).

`packages/database/src/index.ts` SQLite bootstrap:

```sql
ALTER TABLE slack_channels ADD COLUMN project_id TEXT
ALTER TABLE slack_channels ADD COLUMN dismissed_project_ids TEXT NOT NULL DEFAULT '[]'
CREATE INDEX IF NOT EXISTS idx_slack_channels_project_id ON slack_channels(project_id)
```

Production runs on SQLite, so the bootstrap block is what applies the change. Postgres is
applied manually.

Commitments: if `commitments` has no `projectId`, add it the same way (nullable, `SET NULL`).
To confirm during implementation.

## tRPC API

Router `slack` (`packages/api/src/routers/slack.ts`):

| Procedure | Change |
|---|---|
| `updateChannel` | add `projectId: z.string().nullable().optional()` |
| `listChannels` | add `projectId`, `projectName` via left join on `projects` |
| `suggestChannelProjects` | new query, read-only |
| `dismissChannelProjectSuggestion` | new mutation `{ channelId, projectId }` |

New service `packages/api/src/services/slack-project-match.ts` with a pure
`matchChannelToProject(channelName, projects)` function.

## UI surface

- `apps/web/src/app/settings/slack/page.tsx`: project select per channel row, suggestion chip.
  Use `.input`, `.btn`, `.card` classes. Hebrew copy, RTL, dark theme.
- Project page: a "Slack" activity section is a possible later addition (see out of scope).

## Out of scope

- Many-to-many channel↔project links (one project per channel for now).
- Auto-assigning without confirmation.
- A new project page section listing Slack messages. This is a follow-up once the binding exists.
- Backfilling `projectId` on existing commitments and tasks.
- World/workspace inheritance for Slack signals. Covered by `world-separation-all-domains`
  (a channel's world is its project's world when linked, otherwise its own `workspace_id`).

## Open questions

1. The end-of-day Slack summary is `services/slack-daily-digest.ts` on `main` (a separate digest
   that reuses the WhatsApp digest model and renderer). It is not in the stale
   `/Users/alpir/dev/AK_system` checkout, which is why it was not found there. The stored channel
   digests, when built, attach to that run.
2. Should a channel's project also set the world (workspace) for its commitments, or only the
   project? (Proposed: the project's world; see `world-separation-all-domains`.)
3. Is name matching enough for suggestions, or should members/keywords feed the score?
4. Should a meeting with no project but attendees who are active in a project's channel be offered
   a suggested project, so prep is not empty?
5. Should unassigned channels that match nothing be surfaced in the morning briefing?
