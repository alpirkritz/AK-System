# Reviewer report: harness phase 3 (sources and coverage) and phase 4 (new insights)

Verdict: APPROVED WITH NITS — not committed, not deployed. Branch `feat/harness-phase3`, cut from `main` @ `a78adcd`.

Specs: `docs/specs/harness-sources-and-coverage.md`, `docs/specs/harness-new-insights.md`.

## Phase 3 — what was built

- **Source freshness** (`harness-sources.ts`). Eight sources, each with a stamp written by its sync on success and on failure: calendar, Gmail (a failed account marks it failed and names the account), Outlook mail, Slack (bridge ingest and signed events), Teams, WhatsApp (ingest, and the health check when the bridge is healthy), Notion, bank. Limits: 6 hours for calendar, Gmail and Notion; 24 for WhatsApp; 72 for the Mac-bridge sources; 7 days for the bank.
- **Per-kind requirements** in the registry. A detector whose required source is stale answers `skipped_dependency` and retires nothing; one whose source was never synced answers `not_configured`, which does not make a run partial.
- **Slack and Teams as contact.** Slack DMs with a person linked to a Slack user count in both directions. Teams counts by sender address, or in a chat with exactly one other member whose name matches one person; with no Teams data this does nothing.
- **Coverage per person.** `coverage` (channels that exist for the person and whose source is fresh), `blindChannels`, and `canClaimSilence`: with no covered channel and fewer than three meetings in 180 days there are no quiet days, no "quiet" reason and no silence card. The person card shows the channels, or "אין ערוץ מתועד".
- **Attention loaded once per run** and shared by the two detectors that use it.
- **Delivery.** Push selection is from every open live card, not from the dashboard's cut list. Urgent goes on the next allowed run; "attention" goes as one digest a day from 09:00 (or after a later end of quiet hours). A disabled notification type runs no agent and stamps nothing. The push links to its card (`/?insight=<id>`), the widget scrolls to it and outlines it, and says so when the card was closed since. Hugo receives the cards as data.
- **Agents.** The header leaves out behavioral cards with quotes and names stale sources. `get_harness_insights` filters by minimum severity where the list is read and returns the harness state and stale sources.
- **World model.** `TRIGGERED_SPEND` edges and `nodesInWindow` are gone. `HARNESS_NODE_KINDS` and `HARNESS_EDGE_KINDS` list what the indexer writes (14 and 8). A full index reconciles: nodes whose source row is gone or closed are deleted, with the edges left hanging. Per-scope index stamps. Counts are done in SQL. `closedMaterialKey` is pruned of deleted items on each full run.
- **Diagnostics.** A sources table (state, last success, last attempt and error, which kinds depend on it); a kind that is currently held shows the source holding it.

## Phase 4 — what was built

- **Admission process.** Shadow cards can be judged "מועיל" / "לא מועיל"; the verdict stays with the card after it retires. A kind that starts in shadow may go live when it has 14 days in shadow, 5 judged cards and 60% judged useful; otherwise the switch answers with the reason and offers "הפעל בכל זאת" behind a confirmation. With a median above 10 visible cards a day, going live needs a kind to move to shadow in exchange. Each run records how many cards the dashboard shows.
- **N1 `promise_task_stalled`** — accepted commitment, task not started for 21 days; one card per person; urgent only for the owner's own overdue promise in a work world. "טיפלתי" can also close the tasks. While it is in shadow, `stale_commitment` keeps every commitment; once live, a commitment with a task is only on this card.
- **N2 `chased_on_two_channels`** — the same person waiting on two channels; never quotes a message; a stale channel is not counted; urgent when the first message is over a week old and a meeting is within a week.
- **N3 `quote_going_stale`** — an unconverted quote within 7 days of its date or up to 30 days past it; names a meeting with the client when there is one; never urgent, never speaks of payment.
- All three are in **shadow**.

## Measured and not built

- **N4 `time_vs_priorities`** — the owner profile in production holds no priorities, so there is nothing to compare time against. Waiting on the owner.
- **N5 `matter_without_owner`** — every one of the 709 topics that has a source comes from meetings only. The rule ("three channels") cannot fire until topics are extracted from other channels. Dropped for now.

## Checks

- `vitest run` in `packages/api`: 168 files, 1845 tests pass. New: `harness-sources-and-insights.test.ts` (37 tests).
- `pnpm -r run lint`: pass. `pnpm --filter @ak-system/web build`: pass.
- Type-checking: as in the previous report, there is no working gate. With the installed compiler, the web files touched here show no errors.
- Playwright, `e2e/harness-hardening.spec.ts`: 8 of 8 pass — the five from phase 2, plus the deep link (and the "already closed" notice), the sources table with a stale source, and judging a shadow card with the "cannot go live yet" reason. Full suite, run alone: 136 passed, 37 failed, 2 skipped. 36 of the failures are the same 36 that fail on `main`. The 37th, `dashboard-task-open-sort.spec.ts:21`, passed in the full runs of `main` and of phase 2 and failed in this one; run by itself it passed twice on this branch and once on `main`, and it had also failed once on `main` earlier in the day. It is flaky, and it does not touch anything changed here — but one failing run on this branch is on record.

## Replay on a production copy (snapshot 2026-11-30 17:11 UTC)

The replay now stamps every source as healthy at each simulated moment; without that, a copy with no stamps makes every source-dependent detector answer "not configured".

```
── 1. Migration (one run on the data as it is) ──
run status: ok · created 10 · reopened 0 · retired 14
open after (stored): 36 — live 17, shadow 19
  live by kind:   stale_commitment 14, relationship_coaching 3
  shadow by kind: unanswered_thread 9, promise_task_stalled 6, chased_on_two_channels 4
VISIBLE CARDS AFTER MIGRATION: 17
opened by this run and left un-notified (would push): 0

── 2. Replay of the last 30 days ──
kind                          mode    opened  subjects  flaps  max open  open at end
unanswered_thread             shadow      43        37      6        33            9
stale_commitment              live        19        19      0        17           16
chased_on_two_channels        shadow      17        10      7         4            4
calendar_overload             live         9         9      0         1            0
promise_task_stalled          shadow       6         6      0         6            6
commitment_due_no_task        live         2         1      1         1            1
meeting_no_followthrough      live         1         1      0         1            1
reply_backlog                 live         1         1      0         1            1
vat_filing_window             live         1         1      0         1            0
silent_before_meeting         shadow       1         1      0         1            0

visible cards per day: median 15, max 21, last day 19 · runs not fully ok: 0 of 60
```

- The dashboard is unchanged by this release: 17 visible cards, the same as after phase 2. Everything new is in shadow.
- `promise_task_stalled`: 6 people. `chased_on_two_channels`: 17 cards for 10 people in 30 days, 7 of them repeats of the same person. `quote_going_stale`: none (the one open quote is 61 days past its date).
- The median is 15, above the limit of 10, so the first kind to go live will have to name a kind that moves to shadow — or the owner overrides.

## What happens on the day of deploy

- No source has a stamp yet. Until each sync runs once, its source is "never synced": detectors that require the calendar, the bank or Notion answer `not_configured`, and nobody has a covered channel, so no silence is claimed about anyone. Calendar, Gmail and WhatsApp stamps arrive with their next cron run; Slack and Outlook with the next push from the Mac bridge.
- No card is retired by any of that, and nothing is pushed because of it.
- From that day, "attention" cards arrive as one digest a day instead of on the hour.

## Differences from the specs

1. **`reply_backlog` on a stale channel keeps counting what it has** and marks itself a lower bound ("לפחות N", "לא נבדק: Slack"). The spec said not to count the channel; a waiting message is true whatever the freshness, and it is the shrinking that must not be trusted.
2. **Not built from phase 3 section D:** `ON CONFLICT` upserts (the index lock already serialises writers), the 30-back / 14-forward meeting window, explicit `ORDER BY` with `capHit` on capped queries, UTC `occurredAt` for every node kind. The kinds test ("fails when the indexer writes an undeclared kind") is not written.
3. **Not built from phase 3:** the brief's de-duplication against the header; the `--stale` option of the replay; the Playwright test for "אין ערוץ מתועד" on the person card (the logic is unit-tested).
4. **`not_configured` for a never-synced required source** also applies in the first hours after deploy, as described above.
5. **The promotion gate applies only to kinds that start in shadow.** A kind that is live by default and was moved to shadow by the owner can be switched back freely.
6. **Detectors were not moved into a `harness-detectors/` folder.** The new ones are in `harness-detectors.ts` beside the phase-2 ones.
7. **N4 and N5 reports** were run as queries on the snapshot, not added to the replay script.
8. **"פתח משימה"** on the N1 card is not built; the card lists the tasks in "מבוסס על".

## Nits

- The limits (24 hours for WhatsApp, 72 for the Mac-bridge sources) are guesses until a week of real stamps is on the sources table.
- `chased_on_two_channels` repeats for the same person (7 of 17 in the replay). Worth watching in shadow before it goes live.
- The useful rate of `relationship_coaching` and the other behavioral kinds is not part of the promotion gate; they are live by default.
- 36 end-to-end tests fail on `main` for unrelated reasons; untouched.
