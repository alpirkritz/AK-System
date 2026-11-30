# Reviewer report: harness-hardening — phase 1 ("Stop the harness lying")

Verdict: APPROVED WITH NITS — not deployed. Branch `feat/harness-hardening-p1`, cut from `main` @ `254183f`.

Spec: `docs/specs/harness-hardening.md`. Phase 1 covers sections A, B, D, E; from G the `unpaid_invoice`, `reply_backlog`, email rules and `priority_neglected` key; the `personSignals` fix; the push stamp rule and quiet hours from J; the replay tool from M; and the stale / degraded line on the widget.

## What changed

- **Lifecycle** (`harness-lifecycle.ts`, `harness-registry.ts`). A card is an episode of a condition. A retired card reopens when its condition fires again. A card the owner closed stays closed through a per-kind cooldown and then returns only on new material (`new_entity`, `threshold`, `cooldown_only`); a card dismissed as wrong never returns for the same items. Snooze is supported in the service and the API (no button yet). Only a detector that ran cleanly and completely may clear a card, and only after two clean runs (one for date-keyed kinds).
- **Stored vs shown.** Every raw draft is persisted. One-card-per-person, the list ceiling and the behavioral ceiling are applied in `listOpenInsights`, so losing a ranking no longer retires a card.
- **Run ledger and locks** (`harness-runs.ts`, `harness-index-run.ts`, table `harness_runs`). Each run records its trigger, status, counts and one entry per detector (`ok` / `error` / `skipped_dependency`, duration, raw count, truncated, error). `index` and `reason` locks; a held index lock collects the caller's scopes and the holder drains them; an abandoned lock is taken over after 3 × p95 (minimum 15 minutes).
- **One clock** (`lib/local-day.ts`). "Today" and the day of an event are local days in the reasoner, the behavioral detectors, relationship attention and the indexer's window.
- **Facts and wording.** Deterministic templates by default; the model rewords only `cooling_with_open_loop` and `stale_commitment` (the two other phrased kinds are in shadow), its score is ignored, and a rewrite containing a number the detector did not state is discarded. Ranking is severity, score, then oldest first.
- **Detectors.** `unpaid_invoice`: tax invoices only, paid = payments on issued receipts pointing at the invoice; a direct payment with no receipt is reported as "נרשם תשלום — חסרה קבלה". `reply_backlog`: counts conversations (distinct mail threads whose last message is not the owner's, 2–21 days; WhatsApp DMs 2–14 days; Slack DMs only, and only when an owner member is known). Email gate: calendar mail and broadcasts are `fyi`, `recipient_count` stored, a failed classification is an error and not silence. `priority_neglected` no longer embeds the week in its key.
- **Push** (`harness-push-policy.ts`, `apps/web/src/lib/harness-push.ts`). A card is stamped as notified only when something was delivered; three failed attempts and it is stamped anyway, with the failure on the run. Quiet hours and a daily ceiling are owner settings on `/settings/notifications` (defaults 22:00, 07:00, 3).
- **Agents and dashboard.** The world-state header and the widget read the harness state from the ledger. With no cards, the widget stays hidden when the state is `clear` and shows one line when it is `stale` or `degraded`. `personSignals` drops dismissed commitments and deleted meetings, and its insights are selected by person in SQL.
- **Replay** (`scripts/harness-replay.ts`).
- Cron: an index failure no longer skips the reasoner; `deploy/crontab.example` adds `--max-time 240`.

## Checks

- `vitest run` in `packages/api`: 167 files, 1788 tests pass. New: `harness-lifecycle.test.ts` (state machine), `harness-hardening.test.ts` (real cases, locks, ledger, migration, push policy, clock, `personSignals`), `local-day.test.ts`; `email-reply-need.test.ts` extended.
  - `pnpm test` from the repo root runs `drizzle-kit push` first, which fails on an existing test database (`index … already exists`). It works on a fresh `test-data/`. Not caused by this change.
- `pnpm -r run lint`: pass (existing warnings only).
- `pnpm --filter @ak-system/web build`: pass. The build skips type validation. **Correction (found in phase 2):** the "`tsc --noEmit -p apps/web`: 0 errors" first written here was wrong — `npx tsc` does not run in `apps/web` (TypeScript is not installed there), and the empty result was read as a pass. See "Type-checking" under phase 2.
- Browser, local dev server on an empty database with one 10-hour-old run seeded: the dashboard shows "התובנות לא התעדכנו זמן רב — ייתכן שיש דברים שלא נבדקו."; `/settings/notifications` shows the quiet-hours card (RTL, `.card` / `.input` / `.btn`), saving 23:00 and 2 persisted and showed "שעות השקט נשמרו".
- Playwright: see "End-to-end" below.

## Replay on a production copy

Read-only snapshot of production taken 2026-11-30 11:28 UTC (331 insight rows: 3 open, 113 dismissed, 9 acted, 206 retired). Command: `tsx scripts/harness-replay.ts --db <copy> --days 30`.

**Migration (the first run after deploy):**

```
run status: ok · created 24 · reopened 7 · retired 0
notes: stale_commitment truncated; unanswered_thread truncated
open after (stored): 34 — live 14, shadow 20
  live by kind:   stale_commitment 11, relationship_coaching 3
  shadow by kind: unanswered_thread 20
VISIBLE CARDS AFTER MIGRATION: 9  (deploy is blocked above 10)
opened by this run and left un-notified (would push): 0
```

Nine visible cards: six `stale_commitment` at `attention` and the three weekly narratives that were already open. The migration sends no push. The gate of ten holds, by one.

**Thirty days, two runs a day — an upper bound on noise and a lower bound on recall** (nobody presses a button in a replay; a commitment closed later counts as open until the day it was closed):

```
kind                          mode    opened  subjects  flaps  max open  open at end
unanswered_thread             shadow     190        31      0        49           22
stale_commitment              live        22        12      0        22           19
calendar_overload             live         7         7      0         1            0
commitment_due_no_task        live         2         1      1         1            1
silent_before_meeting         shadow       2         2      0         1            0
meeting_no_followthrough      live         1         1      0         1            1
reply_backlog                 live         1         1      0         1            1
vat_filing_window             live         1         1      0         1            0
project_gone_quiet            live         1         1      0         1            1
cooling_with_open_loop        live         1         1      0         1            1

visible cards per day (after the read-time cuts, live only): median 15, max 16, last day 15
runs that were not fully ok: 0 of 60
```

What it says:

- `unpaid_invoice` never fired. The only issued sales documents in production are two quotes.
- One flap in 60 runs. Cards no longer blink in and out.
- `unanswered_thread` would have opened 190 cards for 31 people. It stays in shadow.
- `silent_before_meeting` fired twice in 30 days here against 64 cards in production in November. The replay cannot rewind all contact data, so this is a lower bound; it stays in shadow until phase 2.
- The dashboard would be dominated by `stale_commitment` (19 open at the end). Production has 117 accepted commitments older than 21 days; the detector reads the 20 oldest and marks itself truncated. This is the main thing phase 2 has to fix (one card per person, severity from due date and world).

## Differences from the spec

1. `silent_before_meeting`, `unanswered_thread` and `spend_spike_vs_meetings` are already in shadow. The spec puts shadow mode in phase 2, but once closed cards can reopen, these two would have brought their November noise straight back. The mode is a registry default; the owner switch is still phase 2.
2. `stale_commitment` is never `urgent` in this phase. The spec's rule (urgent only when overdue and in a work world) needs the world of a commitment, which is phase 2. Until then age alone raises nothing.
3. `unpaid_invoice` is `info` while the invoice is inside its payment terms, `attention` once late, `urgent` 14 days after that. The spec names the title and body, not the severity.
4. `harness-reasoner.ts` was not split into `harness-detectors/*`. The lifecycle, registry, runs and push policy are separate files; the detectors and phrasing stay in one.
5. `closedMaterialKey` is not pruned of ids that no longer exist.
6. Nodes and edges are still written read-then-write, not `ON CONFLICT`. The index lock removes the race this was meant to cover; the change belongs with the indexer work in phase 3.
7. `not_configured` exists only as a note on the Slack part of `reply_backlog`, not as a detector status.
8. The weekly narrative writer still skips a person whose model call failed. The kind is `ttl_only`, so nothing is retired by it.
9. Golden fixtures for the ordinary 8-meeting day and the 60-day personal errand belong to detectors rewritten in phase 2 and are not written yet.

## Nits and things to know before deploy

- **Old dismissals come back once.** Rows the owner closed before this change have no record of what was closed. For the seven single-card kinds (reply backlog, proposed pile, quiet projects, …) the card may return once, 7 to 14 days after its last pre-deploy refresh, if the condition still holds. That is the spec's migration rule, and it is the one place a push can follow from old state.
- **The migration counts as one push toward the daily ceiling** on the day of deploy, because it stamps what it opens.
- **A query now writes.** `harness.insights` stamps `first_shown_at` on the cards it returns.
- **Push candidates still pass the read-time cuts.** The spec makes push eligibility independent of them in phase 3.
- **Postgres.** `schema.pg.ts` carries the new columns and table; production is SQLite and gets them from the bootstrap `ALTER TABLE` statements. A Postgres database would need them applied by hand.
- The replay's scratch copies are full copies of the database. Delete them after reading the output.

## End-to-end

`apps/web/e2e/harness-hardening.spec.ts` (new): change, save and reload the quiet-hours settings; refuse a ceiling outside 0–20.

- The new spec plus `notification-preferences`, `notifications` and `person-coaching`: 17 of 17 pass.
- Full suite (`pnpm e2e`, run alone): 131 passed, 36 failed, 2 skipped. The same suite on `main` @ `254183f`: 129 passed, 36 failed, 2 skipped. The 36 failing tests are the same tests, file and line, on both; the two extra passes are the new spec. None of the failing files concerns the harness (meetings, tasks, Slack settings, project page, trading journal and others). This change adds no e2e failure and fixes none.
- The stale line on an empty widget has no Playwright test: the state needs an eight-hour-old run in the database, which the e2e setup cannot seed through the app. It is covered by `harnessRunState` unit tests and the browser check above.

---

# Phase 2 — "Close the loop"

Verdict: APPROVED WITH NITS. Branch `feat/harness-hardening-p2`, cut from `main` @ `e94eae0`. The replay gate (10 visible cards) is exceeded with 17; the owner saw the numbers on 2026-11-30 and chose to keep every old commitment on the dashboard for now ("as long as it does not load the system").

Covers spec sections F, the rest of G, K and L, and the phase-2 items of M.

## What changed

- **Feedback (F).** The card has four actions: טיפלתי, לא עכשיו (מחר / 3 ימים / שבוע), לא רלוונטי, לא נכון. "טיפלתי" on a card about commitments offers "סגור גם את ההתחייבות" (on by default) and marks them `done`. The two dismissals offer "אל תציג שוב על {שם}" when the card has one subject.
- **Commitments.** New status `done` with `done_at`. `commitments.complete` (new) and `waiting.complete` write `done`; `dismissed` keeps meaning "this was never a commitment". Every reasoner run first closes accepted commitments whose task is done or cancelled. An action item whose commitment is done is marked `done`, not `dismissed`.
- **Mutes** (`harness_mutes`). A muted (kind, person) pair produces no card; `project_gone_quiet` honours per-project mutes. Mutes follow a person through a merge.
- **Modes.** Each kind runs `live`, `shadow` or `off`; the owner's choice is stored in `user_settings.harness_detector_modes` and applies at once.
- **Stats.** Per kind over 30 days: shown, acted, dismissed, ignored (shown, left 48 hours, closed by the system), useful rate. Nothing is demoted automatically; a kind with 15 or more shown cards and under 10% useful gets a "מומלץ להעביר למצב שקט" flag and one maintenance card.
- **Detectors (G).**
  - `stale_commitment`: one card per person, no limit on how many commitments are read. Urgent only when a date has passed and the commitment is in a work world (task's world, else source meeting's, else the person's). The new card inherits the commitments the owner closed one by one under the old per-commitment cards.
  - `silent_before_meeting`: one card per person; needs a known rhythm, a recorded last contact, a gap of at least twice the usual (never under 14 days) and a meeting with at most four other people. Stays in shadow.
  - `unanswered_thread`: one card per person; the owner wrote last, the message asks something, 5 to 21 days without an answer, a meeting within a week. No classifier. Stays in shadow.
  - `meeting_no_followthrough`: a meeting whose latest completed analysis has an action item that two days later has no task, is not dismissed, and whose commitment is missing or still a proposal. Those proposals are left out of `proposed_commitment_pile`.
  - `calendar_overload`: a clash needs two different events that each have someone else in them. "Full" means at least the weekday median of the last eight weeks plus two, and at least the second-highest of those eight.
  - `project_gone_quiet`: only a current priority's project, or one with five or more meetings or task changes in the 21–90 day band.
  - `spend_spike_vs_meetings`: month to date against the same days of the three previous months; no meeting count. Stays in shadow.
- **Dashboard (K).** תובנות (insight tier plus anything urgent), five visible and the rest behind "עוד N"; a collapsed תחזוקה row with a count. A reopened card shows "חזר" or "עדיין פתוח" and marks what is new.
- **Diagnostics (L).** `/settings/harness`, linked from Settings: state, "הרץ עכשיו", a table per kind with a mode switch and the stats, the last 20 runs with failing or truncated detectors, the shadow cards of the last 14 days, and the mutes.
- **Silent first run.** The first run after this release is silent like the first migration (`LIFECYCLE_VERSION = 2`): the per-person cards are not news.

## Checks

- `vitest run` in `packages/api`: 167 files, 1808 tests pass (20 new, 13 rewritten for the new rules).
- `pnpm -r run lint`: pass. `pnpm --filter @ak-system/web build`: pass.
- **Type-checking.** There is no working type gate in this repository. With the compiler that is installed (`packages/api/node_modules/.bin/tsc --noEmit -p apps/web`) the project has about 3,500 errors on `main`, nearly all cascades of the Postgres-or-SQLite database type. In that output the web files this work touched (`HarnessWidget.tsx`, `settings/harness/page.tsx`, `settings/notifications/page.tsx`, `lib/harness-push.ts`, both cron routes) have no errors, and the API files it touched show only the same cascade codes as every other API file. That is weaker than a clean compile and is the best available.
- Browser, local dev server with seeded data: the two groups render; "טיפלתי" with the checkbox closed two commitments as `done`; "לא רלוונטי" with "אל תציג שוב על יוסי כהן" wrote the mute and removed the card; "הרץ עכשיו" in diagnostics ran and recorded a run.
- Playwright, `e2e/harness-hardening.spec.ts`: 5 of 5 pass — act / snooze / dismiss-with-mute and removing the mute; the mode switch; the stale line on an empty widget; quiet hours (two tests). Full suite, run alone: 133 passed, 37 failed, 2 skipped. 36 of the failures are the same 36 that fail on `main`. The 37th was one of the new tests (the mode switch): the test clicked "הרץ עכשיו" and left the page before the request was sent, so no run happened. The test now waits for the server's answer, and its seeded card is made to rank first because the shared e2e database keeps other specs' cards. After the fix the spec passed 5 of 5 twice in a row on the used database; the full suite was not run again.

## Replay on a production copy (snapshot 2026-11-30 13:09 UTC)

Production already shows phase 1 at work: the ledger holds 14 index runs since the deploy, all `ok`. The first reasoner run on the new code had not happened yet when the snapshot was taken.

```
── 1. Migration (one run on the data as it is) ──
run status: ok · created 23 · reopened 0 · retired 0
open after (stored): 26 — live 17, shadow 9
  live by kind:   stale_commitment 14, relationship_coaching 3
  shadow by kind: unanswered_thread 9
VISIBLE CARDS AFTER MIGRATION: 17  (deploy is blocked above 10)
opened by this run and left un-notified (would push): 0

── 2. Replay of the last 30 days — upper bound on noise, lower bound on recall ──
kind                          mode    opened  subjects  flaps  max open  open at end
unanswered_thread             shadow      43        37      6        33            9
stale_commitment              live        19        19      0        17           16
calendar_overload             live         9         9      0         1            0
commitment_due_no_task        live         2         1      1         1            1
meeting_no_followthrough      live         1         1      0         1            1
reply_backlog                 live         1         1      0         1            1
vat_filing_window             live         1         1      0         1            0
silent_before_meeting         shadow       1         1      0         1            0

visible cards per day: median 15, max 21, last day 19 · runs not fully ok: 0 of 60
```

- `unanswered_thread`: 190 cards in phase 1's replay, 43 now, one per person. Still too many to go live.
- `silent_before_meeting`: one card in 30 days.
- `project_gone_quiet` and `cooling_with_open_loop` no longer fire on this data.
- **The gate fails: 17 visible cards against a limit of 10.** Fourteen are `stale_commitment`, three of them urgent. Phase 1 hid this behind its limit of 20 commitments. The data behind it: 48 accepted commitments older than 21 days, about 17 people. 35 are things others owe the owner and 13 are the owner's. 24 already have a task, and every one of those tasks is still `not_started`.

## Decision on old commitments (owner, 2026-11-30): keep them all

The rule stays as built (first row). The alternatives, counted on the same snapshot, are kept here in case the list proves too long:

| Rule | People | Commitments |
|---|---|---|
| As built: every accepted commitment older than 21 days | 17 | 48 |
| Only commitments with no task (a task is already tracking the rest) | 9 | 24 |
| Only the owner's own promises | 7 | 13 |
| The owner's own promises with no task | 4 | 5 |

The widget shows five cards and puts the rest behind "עוד N" under any of these, so this decides what is counted and pushed, more than what is first seen.

## Differences from the spec

1. Contact coverage (section H) is phase 3, so `silent_before_meeting` does not check it yet. It is in shadow.
2. `requires` (source freshness, section C) is phase 3 and is not in the registry.
3. The diagnostics page has no sources table (section C) for the same reason.
4. The mute option appears on a card with one subject: a person, or exactly one project. Cards about several items have no mute.
5. The reconcile of commitments against closed tasks runs on every reasoner run, not only the full one, so no detector needs its own join on `tasks`.
6. `closedMaterialKey` is still not pruned of ids that no longer exist (carried over from phase 1).
7. Mobile: `waiting.complete` now writes `done`. The mobile app calls it with the same signature; no mobile change.
