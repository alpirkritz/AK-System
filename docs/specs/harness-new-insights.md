# Harness Phase 4 — new cross-domain insights, earned one at a time

> **Slug:** `harness-new-insights`
> **Status:** v1, approved for implementation by the owner on 2026-11-30 ("develop the two harness items"). Implemented on `feat/harness-phase3`: the admission process, N1, N2 and N3 (all in shadow). N4 and N5 were measured and are not buildable today — see the table. Verdict and replay: `reports/harness-sources-and-insights.md`.
> **Last Updated:** 2026-11-30
> **Baseline:** `origin/main` @ `cc99b81` (release 18)
> **Depends on:** `harness-hardening` (phases 1–2, in production). Candidates N2 and N5 also need `harness-sources-and-coverage` (source freshness) before they can go live.

## Goal

The owner's first request was for cross-organisation insights that are more accurate and more worth acting on. Phases 1 to 3 made the existing ones honest. This phase adds new ones — but the dashboard already shows more cards than the limit the owner and the spec agreed on (17 against 10 after phase 2). So the goal is not "more cards". It is a small number of insights that each connect two domains in a way no single screen shows, admitted only after they have been measured on the owner's real data and judged by the owner, and each one admitted in place of noise rather than on top of it.

The spec has two parts: the **admission process** every new insight goes through, and the **candidates**, each with what the production data says about it today.

## Evidence (production, 2026-11-30)

| Observation | Data |
|---|---|
| What the owner acts on | November: 10 cards acted on — 4 old commitments, 2 weekly narratives, 1 each of "needs a 1:1", VAT window, reply backlog. All are about a specific person or a specific deadline. |
| The dashboard is over its limit | 17 visible cards after phase 2, 14 of them old commitments. |
| A promise with a task is not a promise kept | 61 accepted commitments are linked to a task that is still `not_started`; 24 of them are older than 21 days. 47 tasks have been `not_started` for more than 21 days, 23 of them born from a commitment. |
| Tasks closed quietly while promises stayed open | The first phase-2 run closed 102 commitments whose task was already done or cancelled. |
| People do escalate across channels | 34 people have mail waiting for an answer, 14 have a WhatsApp message waiting; 4 are waiting on both. |
| Quotes go stale | 2 issued quotes, neither converted to an invoice; one passed its valid-until date two months ago. Both are linked to a company, not to a person, and nobody from that company has a meeting in the next 14 days. |
| Projects are thin on the calendar | 34 of 132 meetings in the last 14 days are linked to a project. Time by project cannot be measured; time by world can. |
| The same promise to two people | None found by a first-40-characters comparison of open commitments. |
| One person owing across several projects | None: no person has open "owes me" commitments with tasks in two projects. |
| Topics exist in bulk | 785 topic nodes in the graph. Their quality as "a matter" is unmeasured. |

## Design principles

1. **Two domains or it is not a harness insight.** A card that one screen already shows belongs on that screen.
2. **Nothing goes live un-measured, and nothing goes live un-judged.** Replay first, then shadow on production, then the owner's verdict on real shadow cards.
3. **One in, one out.** While the dashboard is over its limit, a new live kind comes with a kind moving to shadow or a rule that removes at least as many cards as it adds.
4. **A card names who and what to do.** Every card the owner acted on in November did.
5. **A candidate the data does not support is dropped in writing**, so it is not proposed again next quarter.
6. All rules of `harness-hardening` apply: deterministic facts, `materialKey`, registry entry, local days, three-state detector result, source requirements.

## User Stories

- As the owner, I want to see what a new insight would have told me last month before it ever reaches my dashboard.
- As the owner, I want to mark shadow cards as useful or not, so going live is my decision made on evidence.
- As the owner, I want to know when someone is chasing me on two channels at once.
- As the owner, I want to know when a promise I turned into a task has not moved in three weeks.
- As the owner, I want to know when a quote is about to expire, or expired, with no follow-up.
- As the owner, I want to see once a week whether my time went where I said my priorities are.
- As a developer, I want adding a detector to be one file, one registry entry and one fixture.

## Acceptance Criteria

### A. Admission process

- [ ] **Stage 0 — replay.** A candidate is first implemented as a detector with default mode `shadow` and run through `scripts/harness-replay.ts` on a fresh production copy. The replay report for a candidate states: cards opened in 30 days, distinct subjects, flaps, and the cards it would show today (kind and title only in the report file; names stay out of the repository).
- [ ] A candidate that opens **no card in 30 days** or **more than 20** is not deployed. The result is written in this spec's "Candidates" table.
- [ ] **Stage 1 — shadow.** The detector is deployed in `shadow`. Its cards appear only in `/settings/harness` under the shadow list.
- [ ] **Stage 2 — verdict.** Each shadow card has two buttons, "מועיל" and "לא מועיל". The verdict is stored on the card and survives the card's retirement.
- [ ] The kinds table shows, for a shadow kind: shadow cards in the last 14 days, how many were judged, and the share judged useful.
- [ ] **Promotion gate.** The mode switch to `live` is enabled for a shadow kind only when it has run in shadow for at least 14 days, at least 5 of its cards were judged, and at least 60% of the judged were "מועיל". Below that the switch shows why it is disabled. The owner can override with a second, explicit confirmation ("הפעל בכל זאת").
- [ ] **One in, one out.** When the median of visible cards per day over the last 14 days (from `harness_runs`) is above 10, switching a kind to `live` asks which live kind moves to `shadow`, or records the owner's choice to go over the limit.
- [ ] `harness_runs` records, per reasoner run, the number of visible cards after the read-time cuts, so the median is a query and not a guess.
- [ ] A live kind that was promoted through the gate is watched for 30 days: the existing "מומלץ להעביר למצב שקט" flag applies to it with a lower bar (10 shown cards instead of 15).

### B. Candidates

Each candidate is a registry entry and a detector in `packages/api/src/services/harness-detectors/`. "Today" is the count on the 2026-11-30 snapshot under the rule as written.

| # | Kind | Rule | Today | Verdict |
|---|---|---|---|---|
| N1 | `promise_task_stalled` | An accepted commitment has a task; the task has been `not_started` for 21 days or more. One card per person. | 24 commitments; replay: 6 people | **Built, in shadow.** |
| N2 | `chased_on_two_channels` | The same person is waiting for the owner's answer on two or more channels at once. | 4 people; replay: 17 cards for 10 people in 30 days | **Built, in shadow.** |
| N3 | `quote_going_stale` | An issued quote, not converted, within 7 days of its valid-until date or up to 30 days past it. | 0 (one quote is 61 days past) | **Built, in shadow.** No card until a quote nears its date. |
| N4 | `time_vs_priorities` | Weekly: the share of meeting hours per world over 14 days against the worlds of the owner's stated priorities. | **Measured 2026-11-30: not possible.** The owner profile holds no priorities at all, so there is nothing to compare time against. (Hours by world can be computed: about 94% of attended meeting time in the last 8 weeks is in the employer world.) | **Waiting on the owner**: fill in priorities in the profile, then re-measure. |
| N5 | `matter_without_owner` | A topic active on three or more channels within 7 days with no task and no commitment. | **Measured 2026-11-30: cannot fire.** All 709 topics with a source come from meetings only; no topic has a second kind of source. | **Dropped for now.** It needs topics extracted from WhatsApp groups, Slack and mail first — its own piece of work. |
| N6 | `same_promise_twice` | The same promise made to two people or on two channels with no shared task. | 0 | **Dropped.** |
| N7 | `owes_across_projects` | One person owes the owner in several projects. | 0 | **Dropped.** |

#### N1 — `promise_task_stalled` (insight tier)

Domains: commitments × tasks.

- [ ] Fires for a person when at least one commitment has `status = 'accepted'`, a `taskId`, and the task's status is `not_started` with `updatedAt` at least 21 local days ago.
- [ ] Key `promise_task_stalled:<personId>` (or `:sender:<name>` / `:unassigned`, as `stale_commitment` does). `materialKey`: the commitment ids. `reopenOn: new_entity`, cooldown 14 days. Mutable per person.
- [ ] Title: "{name} — {n} הבטחות שהפכו למשימה ולא התחילו". Body: the oldest two, each with who promised and the days since the task was created.
- [ ] Severity: `urgent` only when the owner made the promise, a due date has passed, and the commitment is in a work world (same world rule as `stale_commitment`); otherwise `attention`.
- [ ] **`stale_commitment` stops reporting commitments that have a task — once `promise_task_stalled` is live.** While N1 is in shadow nothing leaves the dashboard (the owner's "keep them all" holds); the moment the owner switches N1 to live, a commitment is on exactly one of the two cards: no task → `stale_commitment`; task that never started → `promise_task_stalled`; task in progress or blocked → neither. On today's data that takes `stale_commitment` from 48 commitments over 17 people to 24 over 9. This is the "one out" for N1.
- [ ] "טיפלתי" with "סגור גם את ההתחייבות" closes the commitments as `done` and offers "סגור גם את המשימות" (off by default), which sets the linked tasks to `done` through `tasks.update` so Notion-synced tasks close there too.
- [ ] Card actions gain "פתח משימה" linking to the oldest task.

#### N2 — `chased_on_two_channels` (insight tier)

Domains: mail × WhatsApp × Slack.

- [ ] Fires for a person when, on at least two of these channels, the person spoke last and is still unanswered: mail (a `needs_reply` thread whose last sender is not the owner, 2–21 days), WhatsApp DM (last message theirs, 2–14 days), Slack DM (last message theirs, 2–14 days). Uses the same conversation rules as `reply_backlog`, computed once and shared.
- [ ] The second channel's message must be **later** than the first's: writing on WhatsApp after a mail went unanswered is chasing; two unrelated old messages are not.
- [ ] Key `chased_on_two_channels:<personId>`. `materialKey`: the conversation ids. `reopenOn: new_entity`, cooldown 7 days.
- [ ] Title: "{name} מחכה לך בשני ערוצים". Body: channel, days waiting and (for mail) subject, earliest first. No message text.
- [ ] Severity `attention`; `urgent` when the first message is more than 7 days old and the person has a meeting with the owner in the next 7 days.
- [ ] The person's conversations stay in `reply_backlog`'s count; this card is the reason to answer them first.
- [ ] `requires` at least two of `gmail` / `outlook_mail`, `whatsapp`, `slack` to be fresh. A stale channel is not counted as a channel the person is waiting on.

#### N3 — `quote_going_stale` (maintenance tier)

Domains: sales documents × calendar.

- [ ] Fires for each `quote` with `status = 'issued'`, a `validUntil`, and no document that has it as `relatedDocumentId` (not converted), when `validUntil` is within the next 7 days or was up to 30 days ago.
- [ ] One card, key `quote_going_stale`; `materialKey`: quote ids; `reopenOn: new_entity`, cooldown 14.
- [ ] Body per quote: client, amount, "פג בעוד N ימים" or "פג לפני N ימים", and — when anyone from the quote's company or the quote's person has a meeting with the owner in the next 14 days — "פגישה עם {name} ב-{date}".
- [ ] Severity `attention` when a meeting is ahead or expiry is within 3 days; otherwise `info`. Never `urgent`.
- [ ] A quote more than 30 days past expiry is not reported. (The one such quote in production today is therefore silent; the owner may cancel it in the app.)
- [ ] Unlike `unpaid_invoice`, this never mentions payment: a quote is not a debt.

#### N4 — `time_vs_priorities` (measure only)

Domains: owner priorities × calendar × worlds.

- [ ] Stage 0 only: a replay report, weekly for the last 8 weeks, of meeting hours per world (timed meetings with at least one other attendee; all-day events and blocks without attendees excluded) beside the worlds of the owner's current priorities.
- [ ] The report states how many priorities have a project, and how many of those projects have a world — the insight is only possible for those.
- [ ] No detector is deployed until the owner has seen the report and said what gap would be worth a card.

#### N5 — `matter_without_owner` (measure only)

Domains: topics × WhatsApp groups × Slack × mail × meetings.

- [ ] Stage 0 only: a replay report of topics that appeared on three or more channels within any 7-day window in the last 30 days, with the count of tasks and commitments carrying the same topic. Topic labels only.
- [ ] The report states how many of those topics are generic words. If more than a third are, the candidate is dropped.

### C. Tests

- [ ] One golden fixture per built candidate for firing and for each reason it must stay quiet:
  - N1: a task in progress → quiet; a task `not_started` for 20 days → quiet; 21 days → fires; the commitment is then absent from `stale_commitment`.
  - N2: mail then WhatsApp → fires; WhatsApp then nothing else → quiet; two channels but the owner answered one → quiet; one of the two sources stale → quiet and `skipped_dependency` or reduced, per section A of `harness-sources-and-coverage`.
  - N3: converted quote → quiet; 31 days past expiry → quiet; expiring in 5 days with a meeting ahead → `attention` with the meeting named; never `urgent`.
- [ ] Promotion gate: under 14 days, under 5 judged, or under 60% useful → the switch is disabled with the reason; override requires the explicit confirmation.
- [ ] One in, one out: with a median above 10 the switch asks for the kind to demote.
- [ ] A verdict survives the card's retirement and is counted in the kind's statistics.
- [ ] Playwright: judge two shadow cards, see the counts change, see the switch stay disabled with its reason.

## Data Model

Apply to `schema.pg.ts`, `schema.ts` and the SQLite bootstrap.

- `harness_insights` gains `shadow_verdict` (text, nullable: `useful` | `not_useful`) and `shadow_verdict_at` (text).
- `harness_runs` gains `visible` (integer, not null, default 0): visible cards after the read-time cuts at the end of the run.
- No new table.

## tRPC API

All `protectedProcedure`, router `harness`.

| Procedure | Type | Input | Change |
|---|---|---|---|
| `judgeShadowInsight` | mutation (new) | `{ id, verdict: 'useful' \| 'not_useful' \| null }` | stores or clears the verdict; only for `mode = 'shadow'` rows |
| `shadowInsights` | query | unchanged | adds `verdict` per card |
| `detectorStats` | query | — | adds, per kind: `shadowDays`, `shadowCards14d`, `judged`, `usefulShare`, `promotable`, `promotionBlockedBy` |
| `setDetectorMode` | mutation | adds `override?: boolean`, `demoteKind?: string` | enforces the gate and the one-in-one-out rule |
| `visibleMedian` | query (new) | `{ days?: number = 14 }` | median visible cards per day |
| `markActed` | mutation | adds `closeTasks?: boolean = false` | N1 |

## Service changes

| File | Change |
|---|---|
| `packages/api/src/services/harness-detectors/` (new folder) | one file per candidate; the phase-2 detectors move here unchanged, completing the split `harness-hardening` asked for |
| `harness-registry.ts` | entries for N1–N3 (and N4, N5 as report-only) |
| `harness-detectors.ts` (`stale_commitment`) | excludes commitments that have a task |
| `harness-reasoner.ts` | shared "waiting conversations" loader for `reply_backlog` and N2 |
| `harness-feedback.ts` | verdicts, promotion gate, visible median |
| `harness-runs.ts` | `visible` |
| `commitment-complete.ts` | optional task close |
| `scripts/harness-replay.ts` | `--candidate <kind>` report; N4 and N5 reports |
| `packages/types/src/harness.ts` | Hebrew labels |

## UI Surface

Requires the UI Designer pass.

- `apps/web/src/app/settings/harness/page.tsx` — verdict buttons on shadow cards; shadow columns in the kinds table; disabled switch with its reason; the "which kind moves to shadow" prompt; the visible-cards median.
- `apps/web/src/components/HarnessWidget.tsx` — "פתח משימה" and "סגור גם את המשימות" for N1.
- `apps/mobile` — no change.

## Rollout

1. **The process** — section A, with no new detector. Deploy. The two existing shadow kinds (`silent_before_meeting`, `unanswered_thread`) are the first to be judged through it.
2. **N1** with the `stale_commitment` change. Replay, then shadow for 14 days. Expected effect on the dashboard when it goes live: old-commitment cards split in two and each list gets shorter.
3. **N3**, then **N2** after `harness-sources-and-coverage` step 1 is in production.
4. **N4 and N5 reports.** Decide from them.

Measured 30 days after each kind goes live:

| Metric | Target |
|---|---|
| Useful rate of the new kind (acted / acted + dismissed + ignored) | ≥ 40% |
| Median visible cards per day | ≤ 10 |
| Cards of the new kind dismissed as "לא נכון" | 0 |

## Out of Scope

- Detectors that traverse the graph, and learned or model-generated insights. Every rule here is deterministic.
- Commitment extraction quality (November: 198 accepted, 172 dismissed) — the largest source of card volume, and its own spec.
- A project status or archive field.
- Slack channels and mentions as channels for N2 (DMs only).
- Insights about money beyond quotes (cash-flow, bank anomalies) — the finance screens own those.
- Mobile UI for verdicts.

## Dropped, and why

- **`same_promise_twice`** — no instance in the data. Would need fuzzy text matching, which is a source of false cards, for a problem that does not occur.
- **`owes_across_projects`** — no instance. Only a quarter of meetings and few commitments carry a project.
- **Channel escalation as a sequence of three** (mail → Slack → WhatsApp) — folded into N2 with two channels; three would fire for nobody today.
- **Expired quote with a meeting ahead** as a hard condition — the only expired quote has no meeting ahead; N3 treats the meeting as extra context instead.

## Open Questions

1. **N1 and "keep them all".** On 2026-11-30 the owner chose to keep every old commitment on the dashboard. N1 moves the half that have a task to a second card. Same total, two lists. Is that the split you want, or should commitments with a task leave the dashboard entirely?
2. **N3 window.** Is 30 days past expiry the right place to stop reminding about a quote?
3. **N4.** What gap between stated priorities and actual hours would you want to hear about — a world with a priority and under some share of your meeting time?
4. **Gate numbers.** 14 days, 5 judged cards, 60% useful: strict enough, too strict?
