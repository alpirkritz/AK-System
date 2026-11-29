# Harness behavioral insights (patterns across meeting analyses and Slack)

Status: draft v2 (2026-11-29), decisions from Alpir folded in. Lands in `main` of `AK-System-clean`.

## Goal

The harness answers structural questions ("silent before a meeting while owing something"). It never
reads what happened *inside* the conversations Alpir already records, so it cannot say "you cut her
off when she raised recognition, twice in three days".

Evidence from the 2026-11-29 backup (`ak_system-2026-11-29.tar.gz.age`, restored to scratch only):

- 325 `harness_insights`, all from deterministic structural detectors (`silent_before_meeting` 149,
  `unanswered_thread` 141, `stale_commitment` 14, ...). None is behavioral.
- 489 `meeting_analyses` carry `mood`, `subtext`, `key_insight`, `score`, `kaizen_keep`,
  `kaizen_improve`. The graph has no node for any of it; `harness-context.ts` reads only `topic`.
- 758 `slack_messages` and 500 `slack_signal` nodes exist but feed nothing behavioral.
- Reading months of 1:1s by hand surfaced real patterns (small talk eating decision time, a topic
  brushed off on 22.11 that came back on 24.11 as a real need, praise and criticism mixed with no
  stated bar). No detector connects it across time.

Build: put analyses and Slack into the graph, tag them once with a fixed taxonomy, add deterministic
detectors over the tags, push the important ones. Gemini phrases; every claim carries a verifiable
quote and date.

## Decisions (from Alpir, 2026-11-29)

1. Behavioral insights **are pushed** (see Push).
2. Names are aliased: "דוד קוטין", "David Kotin", "טינקו", "Tinko" are one person. Everything resolves
   through `person_aliases`.
3. The analysis must know **which world a person belongs to** (Dragontail, Alpir Consulting, DAZ,
   family/personal...), possibly several (Dor Perez: Dragontail and DAZ).
4. Look back **at most 30 days** everywhere, to stay inside budget.
5. Shown on **every person card**.
6. Weekly narrative also goes into Hugo's brief.
7. **Slack is a source**, and its scan cron is visible and controllable in the app UI, not only as an
   API route.
8. Everything ships to `main` in `AK-System-clean`.

## User stories

1. Before a 1:1 I see what I keep doing with this person, with dates and quotes.
2. When someone raises the same need twice and I brushed it aside, I get told.
3. I see when meeting scores with a person trend down.
4. I can trust it: every statement links to the analysis or Slack message and a quote that exists.
5. One person, many names and many worlds, one coherent card.

## Acceptance criteria

### Identity and aliases
- [ ] Every participant, speaker name and Slack user is resolved to one `people.id` through
      `person_aliases.alias_norm` (existing unique index) before tagging. Resolution is case/script
      insensitive and handles Hebrew/English variants.
- [ ] An unresolved name is never guessed: it goes to `identity_queue` and the tag is stored without
      a `personId`.
- [ ] Alias hygiene: speaker labels (`דובר N`, `Speaker N`, `SPEAKER_N`) are rejected as aliases on
      insert, and existing ones are removed by a migration. The 2026-11-29 backup has `דובר 2`
      (and the generic `אחי`, to confirm) as aliases of Tinko; left alone they attribute other
      people's words to him.
- [ ] A test proves "דוד קוטין", "David Kotin", "טינקו", "Tinko" produce one person and one set of
      insights.

### Affiliation (which world)
- [ ] Use the existing model: `workspaces` (`kind`: `employer`, `own_company`, `personal`, ...) and
      `person_workspaces` (many-to-many, `relationship_type`, `reports_to_person_id`). No new table.
- [ ] Meeting workspace = `meetings.workspace_id`; if empty, the workspaces shared by all resolved
      participants; if ambiguous, all shared workspaces are kept.
- [ ] The tagging prompt receives each participant's workspaces and `relationship_type`, and each
      tag stores `workspaceIds`.
- [ ] A person in several workspaces (Dor Perez) gets one card with insights grouped by workspace.
      An insight never mixes evidence from different workspaces unless it is flagged `cross_world`.
- [ ] `personal` workspace (family, friends): only relational tags and a softer detector set.
      `score_decline` and `unclosed_goal_setting` are disabled there; wording is never evaluative.
      Employer and own-company workspaces get the full set.
- [ ] Per-person mute (`people.harness_behavioral`, default true) for anyone Alpir wants excluded.

### Graph
- [ ] `indexHarnessWorld` creates a node per completed `meeting_analyses` row in the window:
      `kind: 'analysis'`, `entity_id` = analysis id, `label` = topic, `summary` = `key_insight`,
      `attrs` = `{score, mood, improveTags, personTags, workspaceIds}`.
- [ ] Edges `ANALYZES` (analysis -> meeting) and `ABOUT` (analysis -> each resolved participant).
      Re-running index is idempotent.
- [ ] Skipped: `status != completed`, or `transcript_text` under 1,500 chars.
- [ ] Slack: one `slack_digest` node per person per day per enabled channel (text of that person's
      messages, thread context kept), edges `AUTHORED_BY` and `IN_CHANNEL`. Source is
      `slack_messages` joined to `slack_members`; enabled channels plus DMs the bot can see (same enabled-channel rule as the
      Slack commitments scan for channels). Not written back to Slack.

### Tagging (once, at analysis time, 30-day horizon)
- [ ] Taxonomy lives in `packages/types` (single source of truth; stable English keys, Hebrew
      labels). Self side: `small_talk_long`, `no_closure`, `solutions_before_questions`,
      `interrupted`, `mixed_praise_and_criticism`, `dismissed_topic`, `vague_expectations`,
      `venting_without_decision`. Person side: `recognition_need`, `overload`, `loss_of_meaning`,
      `role_ambiguity`, `excluded_from_decisions`. Slack digests get person-side tags and `unanswered`.
- [ ] The existing analysis generation call also emits `improve_tags` and `person_tags`
      (`{personId, tag, quote}`) in the same Gemini response: no extra LLM call per meeting. Slack
      digests are tagged by one batched call per run.
- [ ] A quote is `verified` only if it is a substring (whitespace-normalized) of the stored
      transcript or Slack message text; otherwise it is kept as `unverified` and cannot be shown or
      pushed.
- [ ] No diagnostic or clinical labels anywhere (never "impostor syndrome"). Wording is
      observational and hedged ("נראה ש...") with the quote.
- [ ] Budget guard: only analyses and Slack messages from the last 30 days are tagged
      (`HARNESS_BEHAVIORAL_WINDOW_DAYS = 30`). Older rows stay at `tags_version = 0` and are never
      backfilled. Hard cap of tagging calls per day (default 100) with a counter exposed in the UI.
      At the 2026-11-29 snapshot the window holds ~165 analyses.
- [ ] Backfill `harness.backfillAnalysisTags({limit})` is limited to the window, resumable, idempotent.

### Detectors (deterministic, `harness-reasoner.ts`, existing `HarnessInsightDraft` contract)
All windows are <= 30 days. All insights are person-scoped, ttl 21 days, retire automatically when the
condition stops holding.
- [ ] `recurring_self_pattern` — same self tag in >= 3 analyses (>= 3 distinct meetings) with the same
      person in 30 days. Key `recurring_self_pattern:<personId>:<tag>`, severity `attention`, score
      `min(1, 0.5 + 0.1 * count)`.
- [ ] `person_need_resurfaced` — same person tag from the same person in >= 2 sources (meetings or Slack)
      within 14 days. If `dismissed_topic` or `interrupted` appears within +-3 days of either, severity
      `urgent` and the text says it was brushed off. Regression: recognition on 2026-11-22 and
      2026-11-24.
- [ ] `score_decline` — >= 6 analyses in the 30-day window; mean of latest 3 at least 1.0 below the
      previous 3. Key `score_decline:<personId>`.
- [ ] `unclosed_goal_setting` — `vague_expectations` in >= 2 of the last 4 1:1s and no open task or
      commitment mentioning "יעדים" or "קריטריונים" for them.
- [ ] Each `sources` entry carries `analysisId` or `slackTs`, `date`, `quote` (optional fields on
      `InsightSource`; the column is JSON text, no migration).

### Weekly narrative (also for Hugo)
- [ ] For each person with >= 3 sources in the 30-day window, a Sunday run produces one
      `relationship_coaching` insight. Gemini input is the structured evidence (tags, scores, quotes,
      dates, workspaces), not raw transcripts.
- [ ] Validation: any unverified quote or uncited claim drops the whole insight. With the LLM down,
      detectors still publish template text.
- [ ] Included in Hugo's weekly/morning brief and returned by `get_harness_insights`, under the existing
      "קישורים בין תחומים" guard (`agent-clock-and-harness-surfacing.md`).

### Push
- [ ] New notification type `behavioral_insight` in `notification_preferences`, **default on**
      (Alpir's request), overridable per type and per person.
- [ ] `selectInsightsToPush` changes: today person attention stays on the dashboard. New rule for
      behavioral kinds only: `urgent` pushes immediately (max 1 per day, a second waits for the next
      day); `attention` goes in one Sunday digest push (max 3 items). Each insight is pushed once
      (`notified_at`).
- [ ] Lock-screen text is generic: title "תובנה חדשה על הקשר עם <שם פרטי>", body "פתח לצפייה". No
      quotes or tag labels in the push payload; the substance opens in-app via deep link to the
      person card. A setting `behavioral_push_show_text` (default off) allows full text.
- [ ] Muted persons and `personal` workspace insights never push unless that setting is on.

### Surfacing
- [ ] Every person card (`PersonContextCard`): section "מה אני עושה איתה/איתו", grouped by workspace.
      Fewer than 3 sources in the window shows "אין עדיין מספיק נתונים (n/3)", never an empty void.
- [ ] `HarnessWidget` on the dashboard, and `pre-meeting-briefing` for 1:1s (top 2 per attendee).

### Slack scan cron in the UI
- [ ] Settings > Slack (`apps/web/src/app/settings/slack`) shows, for each Slack job (commitments scan
      every 10 min, behavioral digest/tagging): enabled toggle, schedule, last run time, last result
      counts, last error, "הרץ עכשיו". Backed by tRPC (`slack.cronStatus`, `slack.runScan`,
      `slack.setCronEnabled`), not by calling `/api/cron/*` from the browser.
- [ ] The jobs also appear under `/agents/manage` schedules so one screen shows everything that runs.
- [ ] Last-run stamps follow the existing `markAgentRan` convention so a job wired twice runs once per
      slot.

## Data model changes

Both `schema.pg.ts` and `schema.ts`, plus the SQLite bootstrap in `packages/database/src/index.ts`:

| table | change |
|---|---|
| `meeting_analyses` | `improve_tags` text JSON, `person_tags` text JSON, `tags_version` integer default 0, `workspace_ids` text JSON |
| `people` | `harness_behavioral` boolean default true |
| `notification_preferences` | new type `behavioral_insight` (row/config, default on) plus `behavioral_push_show_text` |
| `slack_digest_tags` (new) | `id`, `person_id`, `channel_id`, `day`, `tags` JSON, `quotes` JSON, `workspace_ids` JSON, `tags_version`, unique `(person_id, channel_id, day)` |
| `harness_job_runs` (new, if no existing run-log fits) | `job`, `last_run_at`, `last_ok`, `counts` JSON, `error`, `enabled` |

`harness_nodes.kind`, `harness_edges.kind`, `harness_insights.kind` are free text: `analysis`,
`slack_digest`, `ANALYZES`, `AUTHORED_BY`, `IN_CHANNEL` and the new insight kinds need no schema change.
Check first whether `agent_schedules` / `agent_run_logs` already satisfy the job-run need; reuse before
adding `harness_job_runs`.

## tRPC API shape

- `harness.backfillAnalysisTags({limit?}) -> {tagged, remaining}`
- `harness.personCoaching({personId}) -> {byWorkspace: {workspaceId, insights[], evidence[]}[]}`;
  evidence rows `{source: 'analysis'|'slack', id, date, title, score?, tags[], quote?}`
- `harness.setPersonBehavioral({personId, enabled})`
- `slack.cronStatus()`, `slack.runScan({job})`, `slack.setCronEnabled({job, enabled})`
- `harness.syncToGraph` indexes analyses and Slack digests; `harness.runReasoner` runs new detectors.

## Delivery to main (AK-System-clean)

Correction to v2: Slack is already in `origin/main` (`9855d6a`, "merge Slack capture, people panel,
cache ingest and commitment-task linking"); the earlier claim that it lived only on side branches was
a stale-checkout error. Phase 0 is therefore done. Work happens on `feat/harness-behavioral-insights`
(worktree `AK-System-behavioral`), cut from `origin/main`; nothing is pushed to `main` without review.
One PR per phase:

1. Alias hygiene migration, affiliation plumbing, analysis nodes, tagging with the 30-day guard.
2. Detectors, person-card section, widget, pre-meeting briefing, weekly narrative into Hugo, push.
3. Slack digests (channels and DMs) as a source, and the Slack cron panel in Settings > Slack and
   `/agents/manage`.

Each phase follows the repo pipeline (spec, UI review, tests, `pnpm test && pnpm e2e`, lint, build,
reviewer verdict in `reports/`). Deploy only after `git fetch && git status -sb` shows not behind, and
only from `AK-System-clean`.

## Tests

- Vitest: alias resolution (all four spellings = one person); speaker-label alias rejection;
  affiliation resolution incl. a two-workspace person; detector thresholds and edges (2 vs 3, 30-day
  cut-off, dismissal within +-3 days upgrades severity); quote-substring validation; window and daily
  budget guard; idempotent indexing; push rules (urgent immediate, 1/day, Sunday digest, generic text,
  mute, personal workspace); LLM-down fallback; invalid narrative dropped whole; Slack digest per
  person/day/channel.
- Golden fixture from the 2026-11-29 backup (anonymized): `small_talk_long` on 2026-10-25, 11-15 and
  11-22 within the window yields `recurring_self_pattern`; the 22.11 and 24.11 recognition mentions
  yield an `urgent` `person_need_resurfaced`. (Dates must be shifted so the fixture sits inside the
  30-day window.)
- Playwright: person card section and per-workspace grouping; Settings > Slack cron panel (toggle,
  run now, last-run); push preference toggle.

## Out of scope

- Live in-meeting coaching; ranking people by performance; fixing speaker diarization (known weak:
  most of 2026-11-22 is labelled one speaker, so attribution uses analysis fields, not diarization);
  email and WhatsApp content as a behavioral source (only meetings and Slack now); the existing
  `person_traits` / `person_observations` pipeline; looking back more than 30 days.

## Resolved questions (Alpir, 2026-11-29)

1. Taxonomy: approved as written.
2. Slack cron UI: Settings > Slack plus `/agents/manage` (assumed; no objection raised).
3. `אחי` is noise: removed together with `דובר N` aliases.
4. Family = the `personal` workspace.
5. Slack lands in `main` (already there).
6. Slack scope: enabled channels **and direct messages** the bot can see.
7. Tagging cap 100 calls/day; model is the configured `GEMINI_MODEL`.
