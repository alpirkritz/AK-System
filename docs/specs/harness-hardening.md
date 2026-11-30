# Harness Hardening — a harness you can trust, and insights worth acting on

> **Slug:** `harness-hardening`
> **Status:** v3 approved by the owner on 2026-11-30. Phase 1 deployed 2026-11-30 (release 17). Phase 2 implemented on `feat/harness-hardening-p2` — see `reports/harness-hardening.md` for both verdicts, the replays on production copies, and where the implementation differs from this text. Phases 3–4 not started.
> **Last Updated:** 2026-11-30
> **Baseline:** `origin/main` @ `29f56e4`
> **Extends:** `intelligence-harness`, `harness-situation-alerts`, `harness-world-state-header`, `harness-agent-integration`, `harness-behavioral-insights`, `commitment-insight-noise`, `agent-episodes`. Where this spec changes a decision made there, "Decisions this spec changes" says so.

## Goal

The harness produces cards the owner does not act on, hides cards that matter, and cannot tell "nothing is wrong" from "something broke". This spec hardens the harness itself (lifecycle, run accounting, source freshness, feedback, delivery) and then the detectors, so that every card on the dashboard is true, current and worth a decision — and so that silence from the harness means "checked, clear", never "broken" or "muted by accident".

It is a hardening spec. It adds no new cross-domain insight to production. New detectors are listed at the end as candidates that must enter through shadow mode.

## Evidence

Production snapshot, 2026-11-30 (read-only), 328 insights since 2026-10-06.

| Observation | Data |
|---|---|
| Nothing is open while the detectors are firing | 0 rows `open`; the 08:25 run that morning refreshed 17 rows, every one `dismissed`, `acted` or `retired` |
| A closed or retired card never comes back | `persistInsights` updates by `dedupeKey` and never touches `status`. Seven detectors use a constant key, so one click silences the detector for good; per-entity keys die after one retire, including a retire caused by the `onePerPerson` cut |
| "Unpaid invoices" were quotes | The only two `issued` rows in `sales_documents` are `doc_type = 'quote'`. The detector excludes only `credit_invoice`. The owner has no receivables |
| The reply count is wrong by a factor of six | Card says 456: 441 emails, which is 441 `(thread, person)` rows over 71 threads; 66 were last written by the owner; 418 come from the Outlook work account. WhatsApp: 10, of which 3 are from the last 14 days. Slack: "5" is channels with any activity |
| Two detectors produce almost only noise | November: `silent_before_meeting` 64 cards → 63 expired untouched. `unanswered_thread` 44 cards → 44 expired untouched |
| What the owner does use | 10 `acted` in November: 4 `stale_commitment`, 2 `relationship_coaching`, 1 each `cooling_with_open_loop`, `vat_filing_window`, `reply_backlog` |
| Fixed thresholds describe a normal day | 8.1 meetings per working day against a threshold of 6. 36% of meetings have notes or a task |
| Urgency is age | Every `stale_commitment` older than 42 days is `urgent`, including "buy 3 challahs" |
| A failed detector looks like a resolved problem | A throwing detector returns `[]`; its open cards are retired; the reasoned stamp is written anyway |
| No record of a run | Two timestamps; cron output goes to `/dev/null`; the retired count is computed and discarded |
| The graph is write-mostly | No detector reads `harness_nodes` / `harness_edges`. 6 of 9 edge kinds have zero readers. Nothing is ever deleted, so `personSignals` serves dismissed commitments to Hugo |
| "Silence" ignores where the owner talks | `loadAttention` never reads Slack or Teams, and cannot tell "silent" from "no data source for this person" or "the source is down" |
| Time is UTC | "Today" and day-of-event are UTC; late-night runs reason about yesterday |
| Push is detached from delivery | `notifiedAt` is stamped when nothing was delivered; no quiet hours; the hourly run pushes around the clock |

## Design principles

1. **Three answers, not two.** For each detector on each run: *fired*, *clear*, or *unknown* (error, missing dependency, stale source, truncated). Only *clear* may close a card.
2. **A card is an episode of a condition.** Closing an episode does not close the condition. Nothing is ever muted permanently except by an explicit mute.
3. **Owner intent is explicit.** "Handled", "not now", "wrong" and "never about this" are four different actions.
4. **Deviation from the owner's own baseline, not a constant.**
5. **Absence of data is not absence of contact.**
6. **Facts are deterministic; the model only words them** — and only where wording adds something.
7. **Ranking and capping happen at read time.** What is stored is everything the detectors found; what is shown is a view of it.
8. **Nothing reaches the dashboard un-measured.** New or rewritten detectors run in shadow on real data first.
9. **Every run leaves a record.**
10. **One clock**, for "today" and for the day an event happened.
11. **What is written and never read is removed.**

## User Stories

- As the owner, when I dismiss a card and the situation later changes materially, I want the card back, so that one click never mutes a category.
- As the owner, when I press "טיפלתי" on a promise, I want the promise itself closed.
- As the owner, I want to say "not now" without telling the harness the card was wrong.
- As the owner, I want to say "never show this for this person / project" without losing the detector elsewhere.
- As the owner, when the dashboard shows no insights, I want that to mean the harness ran recently, its sources were alive, and it found nothing.
- As the owner, I want every number on a card to be one I could verify in the app.
- As the owner, I want a card to say someone has gone quiet only if the harness can see how I talk to them.
- As the owner, I want upkeep reminders grouped apart from insights, but never hidden when urgent.
- As the owner, I want to see which insight types earn their place, and to switch one off.
- As the owner, I do not want a push at 02:25, or more than a few a day.
- As Hugo, I want to know whether the insight list is current, stale or degraded.
- As a developer, I want to replay the detectors and the lifecycle over a copy of production before changing a rule.

## Acceptance Criteria

### A. Insight lifecycle

**Storage and view**

- [ ] The lifecycle is computed from the raw output of the detectors, before any cut. Every raw draft is persisted.
- [ ] `onePerPerson`, `MAX_INSIGHTS`, `MAX_BEHAVIORAL_DRAFTS` and the widget's "at most 5" are applied in `listOpenInsights` at read time, never at write time.
- [ ] `status` is one of `open | snoozed | acted | dismissed | retired`. `HARNESS_INSIGHT_STATUSES` lists all five. A separate `mode` column (`live` | `shadow`) says whether the row is visible; the lifecycle is identical in both modes.
- [ ] Every draft carries `materialKey`: the sorted ids of the entities the card is about. The table in section G names it per kind.
- [ ] `closedMaterialKey` is the union of all ids the owner has closed on this row, pruned of ids that no longer exist.

**Registry-driven behaviour.** Each detector declares:

| field | values | meaning |
|---|---|---|
| `retire` | `on_clear` \| `ttl_only` | `ttl_only` cards are never retired by absence, only by `expiresAt` (weekly narrative) |
| `hysteresis` | `true` \| `false` | `true`: retire after two consecutive clear reasoner runs. `false` for kinds whose key embeds a date or period |
| `reopenOn` | `new_entity` \| `threshold` \| `cooldown_only` | when an owner-closed card may reopen |
| `cooldownDays` | number | minimum time after an owner close before any reopen (default 14; 30 for person-relationship kinds; 7 for queue cards) |

**Transitions**

- [ ] **Clear** = the key is absent from the raw output of a detector that returned `ok` and not `truncated`. Only reasoner runs count toward `clearStreak`; index runs do not.
- [ ] **Retired → fires again:** returns to `open`, `episode` increments, `firstSeenAt` resets. `notifiedAt` is cleared only if the row was retired for at least 24 hours.
- [ ] **Owner-closed (acted or dismissed) → fires again inside `cooldownDays`:** stays closed.
- [ ] **Owner-closed → fires again after the cooldown:**
  - `new_entity`: reopens only if `materialKey` contains an id not in `closedMaterialKey`; the card marks those items "חדש מאז שסגרת".
  - `threshold`: reopens only if new ids number at least max(3, 50% of the closed set).
  - `cooldown_only`: reopens if the condition still holds, labelled "עדיין פתוח".
- [ ] **Dismissed with reason `wrong`:** never reopens for the same `materialKey`, regardless of `reopenOn`.
- [ ] **Snoozed:** facts keep refreshing silently. The row wakes when `snoozedUntil` passes, or early if severity becomes `urgent` or its `reopenOn` rule is met. `snoozedUntil` is capped at the card's deadline where one exists (VAT day, meeting date). If the detector is not `ok` at wake time, the row stays snoozed and is rechecked next run. Waking does not re-notify. If the detector is clear at wake time, the row becomes `retired`.
- [ ] **Expiry sweep:** each reasoner run moves `open` rows past `expiresAt` to `retired` with `closedReason = 'expired'`.
- [ ] Closing writes `closedBy` (`owner` | `system`), `closedReason`, `resolvedAt`. A re-fire on a closed row updates `lastFiredAt` and `materialKey` only; it does not touch `updatedAt`, `resolvedAt`, title or body.
- [ ] `markInsightActed`, `dismissInsight`, `snoozeInsight` reject a row that is not `open` or `snoozed`.
- [ ] `closeInsightsForCommitment` removes that commitment id from the card's `materialKey` and closes the card (`closedBy = 'system'`, `source_closed`) only when the set becomes empty.

**Migration (one time, on the first run after deploy)**

- [ ] For owner-closed rows, `closedMaterialKey` is seeded from the ids in `sources`.
- [ ] Only the seven constant-key kinds are re-evaluated with an unknown closed set.
- [ ] The new per-person `stale_commitment` row inherits, as `closedMaterialKey`, the commitment ids of that person's owner-closed old rows.
- [ ] The first run stamps `notifiedAt = now` on everything it opens or reopens, so the migration pushes nothing.
- [ ] The replay report (section M) states how many cards the migration opens. Deploy is blocked above 10 visible cards.

### B. Run accounting and failure handling

- [ ] Each detector returns `{ status, drafts, truncated? }` with `status` in `ok | error | skipped_dependency | not_configured`.
- [ ] A detector that hit an internal `LIMIT` or the reply-classification cap returns `ok, truncated: true`; its card body says "לפחות N".
- [ ] Loaders used by detectors throw on failure instead of returning an empty value. The three known swallow sites are changed: `classifyAmbiguousReplyNeed`, `getSelfPersonIds(...).catch(...)` in `loadAnalysisFacts`, the narrative writer.
- [ ] If `loadReplyNeededThreadIds` or `getSelfPersonIds` fails, every dependent detector is `skipped_dependency`.
- [ ] Every run writes one `harness_runs` row: trigger, start, end, status (`running | ok | partial | failed | skipped_locked`), per-scope index counts with `capHit`, per-detector `{ name, status, ms, raw, truncated, error }`, counts of created / updated / reopened / retired / woken / pushed, how many open cards the read-time cuts hide, model, error.
- [ ] `not_configured` never makes a run `partial`; it appears in diagnostics only.
- [ ] The header and the widget read run state from `harness_runs`, not from `harnessReasonedAt`.
- [ ] Two independent locks, `index` and `reason`, held as `running` rows. An index call that finds the lock held adds its scopes to `harness_index_pending_scopes`, which the lock holder drains before releasing, so no sync-triggered reindex is lost. A reason call that finds the lock held records `skipped_locked`.
- [ ] A lock is considered abandoned after 3 × the p95 duration in `harness_runs`, minimum 15 minutes.
- [ ] Nodes and edges are written with `ON CONFLICT … DO UPDATE`. Insights are written read-then-write inside the `reason` lock, because the lifecycle is status-conditional.
- [ ] `harness_runs` rows older than 30 days are deleted by the full run.
- [ ] `deploy/crontab.example` adds `--max-time 240` to both harness lines.

### C. Source freshness

- [ ] Each sync writes a "last successful sync" stamp on success: `whatsapp`, `gmail`, `outlook_mail`, `slack`, `teams`, `calendar`, `notion`, `bank`. `accountErrors` from email sync mark that account's stamp as failed instead of being dropped.
- [ ] Each detector declares `requires: Source[]`. If a required source's last success is older than its limit, the detector is `skipped_dependency`.

| Source | Limit |
|---|---|
| `calendar`, `gmail`, `notion` | 6 h |
| `whatsapp` | 24 h |
| `outlook_mail`, `slack`, `teams` (Mac bridge) | 72 h |
| `bank` | 7 days |

- [ ] Diagnostics lists every source with its last success and whether it is over its limit.

### D. One clock

- [ ] `localDay(instant, tz)` (timezone from the `TIMEZONE` env var, default `Asia/Jerusalem`) is the only way to turn a timestamp or epoch into a day in `harness-reasoner.ts`, `behavioral-detectors.ts`, `relationship-attention.ts`, `harness-context.ts`. Cut-offs use `localMidnightToUtc`.
- [ ] Every detector and every `loadAttention` call receives `ctx.now`. `detectCoolingWithOpenLoop` passes it; `detectStaleCommitments` no longer calls `Date.now()`.
- [ ] Tests: with `now = 2026-11-30T22:30:00Z` the reasoner's day is 1 December; a WhatsApp message at 23:30Z on 30 November counts as contact on 1 December.

### E. Facts, wording and ranking

- [ ] Each draft carries `facts`: the formatted tokens (numbers, names, dates) its text is built from. `insightFactsHash` = `kind + severity + materialKey + facts`, with day counters bucketed (7 / 14 / 21 / 30+) so the hash does not change daily.
- [ ] Deterministic Hebrew templates are the default text. The model is called only for kinds marked `phrase: true` in the registry (initially `cooling_with_open_loop`, `stale_commitment`, `silent_before_meeting`, `unanswered_thread`).
- [ ] For phrased kinds, every digit sequence in the model's output must be one of the `facts` tokens or on a small allow-list (`1:1`); otherwise the template is used. The model's `score` is ignored.
- [ ] Behavioral kinds stay verbatim, as today.
- [ ] Ranking is deterministic: severity, then score, then `firstSeenAt` ascending.

### F. Feedback

- [ ] The card offers: **טיפלתי**, **לא עכשיו** (1 / 3 / 7 days), **לא רלוונטי**, **לא נכון**; and inside the last two an optional **אל תציג שוב על {שם}**.
- [ ] **טיפלתי** on a card whose `materialKey` is commitments shows "סגור גם את ההתחייבות" (checked by default) and sets those commitments to `done`.
- [ ] `commitments.status` gains `done`, with `done_at`.
  - `commitments.complete` (new) and `waiting.complete(kind: 'commitment')` set `done` and call `closeInsightsForCommitment`.
  - `commitments.dismiss` stays limited to `proposed`.
  - There is no write hook on tasks (nine files write `tasks`). Detectors join `tasks` and skip commitments whose task is `done` or `cancelled`; the full run reconciles such `accepted` commitments to `done`.
  - `applyCommitmentState` treats `done` as completed, not dismissed. Proposal de-duplication treats `done` like `accepted`. The DM scan keeps using only `dismissed` rows as negative examples.
- [ ] No detector reports a commitment that is `done`, or whose linked task is `done` or `cancelled`.
- [ ] **אל תציג שוב על X** writes a `harness_mutes` row `(kind, entityNodeId)`. A muted pair produces no draft. When people are merged, their mutes are re-pointed to the surviving person. Mutes are listed and removable in diagnostics.
- [ ] `first_shown_at` is set the first time `harness.insights` returns the card to the widget or a push includes it.
- [ ] Useful rate per kind over 30 days = `acted / (acted + dismissed + ignored)`, counting only rows with `closedBy = 'owner'` for the first two, by `resolvedAt`. `ignored` = shown, open at least 48 hours after `first_shown_at`, then closed by the system. Snoozes and never-shown cards are excluded.
- [ ] There is no automatic demotion. When a kind has at least 15 shown cards in 30 days and a useful rate under 10%, diagnostics flags "מומלץ להעביר למצב שקט" and one maintenance-tier notice card says so. Only the owner changes the mode. The existing per-kind severity downgrade (`agent-episodes`) is unchanged except that it uses the corrected stats.

### G. Detector registry and corrections

- [ ] One registry declares for every kind: tier (`insight` | `maintenance`), subject, default mode, `requires`, `phrase`, `retire`, `hysteresis`, `reopenOn`, `cooldownDays`, and its `materialKey`. Tier is assigned per kind in the table below, not derived.
- [ ] Mode is switchable per kind in diagnostics (stored in `user_settings.harness_detector_modes`). Shadow rows are never returned by `harness.insights`, never in the header, brief, meeting prep or a push.
- [ ] On release `silent_before_meeting` and `unanswered_thread` are `shadow`. They go live only by the owner's switch, with replay and live shadow counts shown beside it.

| Kind | Tier | Key / `materialKey` | Required behaviour |
|---|---|---|---|
| `unpaid_invoice` | maintenance | constant / invoice ids; `new_entity` | Owner's rule: a tax invoice is paid when a receipt was issued for it; no receipt means not paid. Only `tax_invoice`, `status = 'issued'`, `creditedByDocumentId` null. Paid amount = payments on every **issued `receipt`** whose `relatedDocumentId` is the invoice, compared in document currency. Payments recorded directly on the invoice without a receipt do not count as paid; the card then says "נרשם תשלום — חסרה קבלה" for that invoice. Never `quote`, `proforma`, `receipt`, `tax_invoice_receipt`, `credit_invoice`. Card title "ממתין לתשלום"; body lists client and open amount |
| `reply_backlog` | maintenance | constant / conversation ids; `threshold`, cooldown 7 | Email: distinct `gmail_thread_id`, last message not from the owner (derived from `from` and `getOwnerEmails()`), 2–21 days old, `needs_reply`. WhatsApp DMs: last message not from the owner, 2–14 days old. Slack: DMs only (`slack_channels.kind = 'dm'`) where the last message is not from the `is_self` member; if no `is_self` member exists the Slack part is `not_configured`. Card lists up to 5 named conversations, oldest first; the title number is the verified sum |
| Email reply-need | — | — | `recipient_count` column, written whenever null (the 30-day refetch backfills it). Calendar mail is `fyi`: subjects starting `Accepted:`, `Declined:`, `Tentative:`, `Canceled:`, `Invitation:`, `Updated invitation:`, `הזמנה:` and the Outlook Hebrew equivalents. More than 5 recipients is `fyi` unless the owner is the only `To`. `messageCount <= 1` leaves the gate. `ingestWorkMail` rejects, and records on the run, an `accountEmail` without `@` |
| `unanswered_thread` | insight | `unanswered_thread:<personId>` / thread ids; `new_entity` | The owner wrote last, the stored snippet matches `ASK_TEXT`, no answer for 5–21 days, a meeting with that person within 7 days. One card per person. Shadow |
| `silent_before_meeting` | insight | `silent_before_meeting:<personId>` / meeting id; `cooldown_only`, 30 | All of: `isEligible`; contact coverage (section H); gap ≥ max(14 days, 2 × `expectedGapDays`); the meeting has at most 4 non-owner attendees. Never fires on "no recorded contact". Shadow |
| `cooling_with_open_loop` | insight | per person / commitment ids; `cooldown_only`, 30 | Logic unchanged |
| `stale_commitment` | insight | `stale_commitment:<personId>` / commitment ids; `new_entity` | One card per person. World of a commitment = linked task's workspace, else source meeting's, else the person's affiliation. Severity: `urgent` only when a due date has passed and the world is a work world; personal or unknown world → `attention` at most, never `urgent`. Age alone never raises severity |
| `commitment_due_no_task` | insight | constant / commitment ids; `new_entity` | Logic unchanged |
| `meeting_no_followthrough` | insight | constant / meeting ids; `threshold`, cooldown 7 | A meeting whose latest completed analysis has at least one action item that, 2 days later, has no `taskId`, is not `dismissed`, and whose commitment is missing or still `proposed`. Those commitments are excluded from `proposed_commitment_pile` |
| `proposed_commitment_pile` | maintenance | constant / commitment ids; `threshold`, cooldown 7 | Logic unchanged apart from the exclusion above |
| `priority_neglected` | insight | `priority_neglected:<priorityId>` / ISO week; `cooldown_only`, 21 | Key no longer embeds the week, so a dismissal holds |
| `calendar_overload` | maintenance | per day (no hysteresis) / meeting ids | Overlap only between two meetings that each have a non-owner attendee and different `calendarEventId`. "Full day" when the count is ≥ the weekday median of the last 8 weeks + 2 and ≥ the second-highest of those 8 |
| `project_gone_quiet` | maintenance | constant / project ids; `new_entity` | Only projects linked to a current owner priority, or with at least 5 meetings / task changes in the 21–90 day band. Per-project mute |
| `spend_spike_vs_meetings` | maintenance | per month (no hysteresis) | Month-to-date against the same day-of-month span of the three previous months. Meeting count removed from the text. Starts in `shadow` until the transfer categories are settled (open question 1) |
| `vat_filing_window` | maintenance | per period (no hysteresis) | Logic unchanged |
| `project_world_conflict`, `notion_world_disagreement` | maintenance | as today / item ids; `new_entity` | Logic unchanged |
| `recurring_self_pattern`, `person_need_resurfaced`, `score_decline`, `unclosed_goal_setting` | insight | as today / analysis ids; `new_entity`, cooldown 30 | Logic unchanged; never phrased |
| `relationship_coaching` (weekly narrative) | insight | as today; `retire: ttl_only` | Never retired by absence; `openNarrativeKeys` special case is replaced by the registry flag |

### H. Contact coverage

- [ ] `loadAttention` also counts: Slack DMs with the person (via `person_external_ids`), and Teams messages — inbound by `from_email`, and both directions in `oneOnOne` chats whose single other member name matches exactly one person.
- [ ] `PersonAttention.coverage` = channels on which the person is addressable (email on file; WhatsApp link; Slack external id; Teams email or unique name) **and** whose source is within its freshness limit (section C).
- [ ] A silence-based card requires at least one covered messaging channel, or at least 3 past meetings with the person in 180 days. Otherwise the person card shows "אין ערוץ מתועד" and no silence claim is made anywhere.
- [ ] `packages/types/src/relationship.ts` `ContactChannel` matches the service type.

### I. World model

**Decision:** detectors keep reading source tables. The graph is a read cache for agents and the person view; it must be honest and no larger than its readers need.

- [ ] Each full index reconciles: nodes and edges of a scope not seen in this walk, whose source row is gone or left the window, are deleted.
- [ ] `personSignals` filters by live status (no `dismissed` / `done` commitments, no missing meetings), and `harness.personSignals` selects insights by `personId` in SQL instead of filtering the global top 10.
- [ ] The `get_harness_insights` severity filter runs in the query with the router's min-rank meaning, and the tool returns `lastRun` state.
- [ ] Removed as unread: `TRIGGERED_SPEND` edges, `nodesInWindow`. `HARNESS_NODE_KINDS` / `HARNESS_EDGE_KINDS` list exactly what is written.
- [ ] Meetings are indexed 30 days back and 14 forward. Every capped query has an explicit `ORDER BY`; a cap hit is recorded on the run.
- [ ] Per-scope index stamps; the header reports the oldest scope.
- [ ] `worldStateSummary` uses `COUNT(*) GROUP BY kind`. `occurredAt` is UTC ISO for every node kind.

### J. Agents and delivery

- [ ] The world-state header has explicit states: **active**, **clear** ("נבדק לפני X · אין תובנות פתוחות"), **stale** (no successful reasoner run for 8 h — the existing rule — or any required source over its limit), **degraded** (the same detector in `error` for 3 consecutive runs or 6 hours; names listed). Hugo is told not to say "nothing open" when stale or degraded.
- [ ] The header, morning brief and meeting prep exclude behavioral detector cards that carry quotes; only the weekly narrative may appear, as `harness-behavioral-insights` specifies. The brief does not repeat insights already in the header of the same prompt.
- [ ] Push eligibility is by severity and independent of tier and of the widget cap: `urgent` of any kind; `attention` only for `SITUATION_INSIGHT_KINDS`.
- [ ] `notifiedAt` is stamped when any channel delivered or the in-app notification was created. A failed attempt increments `push_attempts`; after 3 the card is stamped anyway and the failure is recorded on the run.
- [ ] Hugo is not run for `harness_insight` when that notification type is disabled.
- [ ] Quiet hours and the daily push budget are owner settings on `/settings/notifications`: start, end, and maximum harness pushes per day. Defaults 22:00, 07:00 and 3.
- [ ] Quiet hours apply to `pushHarnessInsights` and `pushBehavioralInsights`. Held cards go on the first run at or after the end of quiet hours.
- [ ] `attention` cards go as one digest a day, on the first run at or after 09:00 (or the end of quiet hours if later); `user_settings.harness_digest_sent_on` holds the local date. The daily budget caps all harness pushes.
- [ ] When routed, Hugo receives per insight: id, kind, title, body, sources. The link is `/?insight=<id>` for a single card and `/?insights=open` otherwise; the widget scrolls to and expands the target.

### K. Dashboard

- [ ] The widget shows **תובנות** (tier `insight`, plus every `urgent` card of any tier) and a collapsed one-line **תחזוקה** row with a count.
- [ ] At most 5 cards are visible in the main list; the rest are behind "עוד N".
- [ ] With no open cards, the widget stays hidden when the state is **clear**. When **stale** or **degraded** it shows one line saying so, with a link to diagnostics.
- [ ] A reopened card shows "חזר" or "עדיין פתוח" and marks new items.

### L. Diagnostics page

- [ ] `/settings/harness`: last 20 runs (time, trigger, status, duration, counts, failing or unconfigured detectors); sources with last success; a table per kind (tier, mode, shown, acted, dismissed, ignored, useful rate, "suggest shadow" flag) with a mode switch; shadow cards of the last 14 days; mutes with remove; "הרץ עכשיו".

### M. Replay and tests

- [ ] `scripts/harness-replay.ts --db <sqlite copy> --days 30` copies the database to a scratch file and runs detectors **and lifecycle** there, one simulated day at a time. The model and the reply classifier are stubbed (unlabelled threads count as unknown). It refuses the configured production path.
- [ ] The replay filters by time where the data allows: commitments by `createdAt <= D` and treated as open unless closed with `updatedAt <= D`; payments, tasks, notes and messages by their own dates. Its output is labelled "upper bound on noise, lower bound on recall" and prints per kind: cards opened, distinct subjects, open → retired → open flaps, and the number of cards the migration would open.
- [ ] Golden fixtures with expected results: two issued quotes → no `unpaid_invoice`; an invoice paid through a receipt → no card; a credited invoice → no card; the owner as attendee → no person card; a broadcast status mail sent by the owner → not in the backlog; a calendar acceptance → `fyi`; an ordinary 8-meeting day → no `calendar_overload`; a 60-day-old personal errand → `attention`, never `urgent`; an invoice with a direct payment and no receipt → still reported, with the missing-receipt note.
- [ ] State-machine tests for every transition in A, including: a card cut by `onePerPerson` does not retire; a truncated detector does not advance `clearStreak`; a date-keyed card retires on the first clear run; snooze waking early on `urgent`; the migration opening no pushes.
- [ ] A throwing or `skipped_dependency` detector does not retire its cards.
- [ ] Tests for push (stamp rule, quiet hours, daily budget, disabled type), both locks and the pending-scopes drain, reconcile-on-delete, `personSignals` returning a low-ranked person insight, stale-source skipping.
- [ ] Playwright: act / snooze / dismiss-with-mute on a card; the stale line on an empty widget; the diagnostics mode switch.

## Data Model

Apply to `packages/database/src/schema.pg.ts` (types) and `schema.ts` (SQLite), plus idempotent bootstrap in `packages/database/src/index.ts`. Production runs SQLite (`DATABASE_PATH` in `deploy/production.env`), so the bootstrap `ALTER TABLE … ADD COLUMN` statements are the production migration; `NOT NULL DEFAULT` columns follow the existing pattern there.

### `harness_insights` — new columns

| column | type | notes |
|---|---|---|
| `tier` | text, not null, default `'insight'` | |
| `mode` | text, not null, default `'live'` | `live` \| `shadow` |
| `material_key` | text | current entity ids |
| `closed_material_key` | text | union of ids the owner closed |
| `facts` | text | JSON tokens |
| `episode` | integer, not null, default 1 | |
| `first_seen_at`, `first_shown_at`, `last_fired_at` | text | |
| `clear_streak` | integer, not null, default 0 | |
| `closed_by` | text | `owner` \| `system` |
| `closed_reason` | text | `acted` \| `wrong` \| `not_relevant` \| `condition_cleared` \| `source_closed` \| `expired` |
| `resolved_at`, `snoozed_until` | text | |
| `push_attempts` | integer, not null, default 0 | |

Index on `(status, mode, tier)`.

### `harness_runs` — new table

`agent_run_logs` was checked: it is keyed by agent run with no place for per-detector results. This is the run log `harness-behavioral-insights` left optional.

`id` PK · `trigger` (`cron_full` | `cron_hourly` | `incremental` | `manual` | `replay`) · `lock` (`index` | `reason`) · `status` · `started_at` · `finished_at` · `index_json` · `detectors_json` · `created` / `updated` / `reopened` / `retired` / `woken` / `pushed` / `hidden_by_cuts` (integers) · `model` · `error`. Index on `started_at`.

### `harness_mutes` — new table

`id` PK · `kind` (not null) · `entity_node_id` (not null) · `created_at`. Unique on `(kind, entity_node_id)`.

### Other

- `person_email_threads.recipient_count` integer, nullable.
- `commitments`: status gains `done`; `done_at` text, nullable.
- `user_settings` (one row, typed columns) gains: `harness_detector_modes`, `harness_scope_stamps`, `harness_source_stamps`, `harness_index_pending_scopes` (JSON text), `harness_digest_sent_on` (text), `harness_quiet_start` (text, default `'22:00'`), `harness_quiet_end` (text, default `'07:00'`), `harness_push_daily_max` (integer, default 3).

## tRPC API

All `protectedProcedure`, router `harness`.

| Procedure | Type | Input | Change |
|---|---|---|---|
| `insights` | query | adds `tier?` | applies the read-time cuts; adds `tier`, `episode`, `reopened`, `newItemIds`, `firstSeenAt`; sets `first_shown_at` |
| `markActed` | mutation | `{ id, closeUnderlying?: boolean = true }` | |
| `dismissInsight` | mutation | `{ id, reason?: 'wrong' \| 'not_relevant' = 'not_relevant', muteEntity?: boolean }` | |
| `snoozeInsight` | mutation (new) | `{ id, days: 1 \| 3 \| 7 }` | |
| `runs` | query (new) | `{ limit?: number = 20 }` | |
| `detectorStats` | query (new) | — | per kind: tier, mode, counts, useful rate, suggestShadow |
| `setDetectorMode` | mutation (new) | `{ kind, mode: 'live' \| 'shadow' \| 'off' }` | |
| `shadowInsights` | query (new) | `{ days?: number = 14 }` | |
| `sources` | query (new) | — | per source: last success, over limit |
| `mutes` / `removeMute` | query / mutation (new) | `{ id }` | |
| `worldState` | query | — | adds `state`, `lastRun`, `scopes`, `sources` |
| `personSignals` | query | unchanged | SQL filter by `personId` |
| `runReasoner`, `syncToGraph` | mutation | unchanged | take their lock and write a run row |

`commitments.complete` (new, `{ id }`). `waiting.complete` writes `done` for commitments. Mobile calls `commitments.dismiss` and `waiting.complete` (`apps/mobile/lib/data.ts`); both keep their signatures. Mobile calls no `harness.*` procedure.

## Service changes

| File | Change |
|---|---|
| `packages/api/src/services/harness-reasoner.ts` | Split into `harness-detectors/*.ts` + `registry.ts`, `harness-lifecycle.ts`, `harness-phrasing.ts`; `reasonAndPersist` orchestrates and writes the run row |
| `harness-runs.ts`, `harness-mutes.ts`, `harness-sources.ts` (new) | run rows and locks; mutes; source stamps and freshness |
| `packages/api/src/lib/local-day.ts` (new) | `localDay`, `localMidnightToUtc` |
| `relationship-attention.ts` | Slack and Teams channels; `coverage`; `now` everywhere |
| `email-sync.ts`, `work-comms-ingest.ts`, `email-reply-need.ts` | `recipient_count`; calendar and broadcast rules; `accountEmail` validation; source stamps |
| `harness-context.ts` | reconcile, bounded meeting window, ordered caps, per-scope stamps, removed edges, UTC `occurredAt`, upserts |
| `harness-header.ts` | states from `harness_runs` and source stamps |
| `commitments.ts`, `action-item-link.ts`, `routers/commitments.ts`, `routers/waiting.ts` | `done` |
| `behavioral-detectors.ts`, `behavioral-narrative.ts` | registry entries; throwing loaders |
| `apps/web/src/lib/harness-push.ts`, `harness-incremental.ts` | stamp rule, quiet hours, budget, ids and sources to Hugo; pending-scopes on a held lock |
| `apps/web/src/app/api/cron/harness-insights/route.ts`, `harness-reason/route.ts` | an index failure no longer skips the reasoner |
| every sync cron | write its source stamp on success |
| `scripts/harness-replay.ts` (new) | replay |

## UI Surface

Requires the UI Designer pass (RTL, dark theme, `.card` / `.btn` / `.input`).

- `apps/web/src/components/HarnessWidget.tsx` — two groups, the four actions with a small "לא עכשיו" menu, reopened / still-open badges, new-item marks, stale / degraded line, deep-link focus. New Hebrew labels are added to `packages/types`, not inline.
- `apps/web/src/app/settings/harness/page.tsx` (new) — diagnostics; linked from `/settings`.
- `apps/web/src/app/settings/notifications/page.tsx` — quiet-hours start and end, daily push maximum (read and written through the existing settings procedures, extended with the three fields).
- `apps/web/src/components/people/PersonContextCard.tsx` — coverage line and the "אין ערוץ מתועד" state.
- `apps/mobile` — no UI change.

## Decisions this spec changes

| Earlier decision | Change | Why |
|---|---|---|
| `intelligence-harness`: dismissed insights do not reappear | True inside the cooldown and for unchanged facts; a card reopens on new material | One dismissal muted whole categories |
| `intelligence-harness`: widget hidden when empty | Hidden only when the state is clear | Empty and broken looked the same |
| `intelligence-harness`: Gemini phrases and ranks | Phrases only, and only marked kinds | Ranking must be reproducible; structured cards gain nothing from rewording |
| `harness-situation-alerts`: `unpaid_invoice` = any issued non-credit document | Tax invoices, net of receipts and credits | Quotes were reported as debt |
| `harness-situation-alerts`: fixed thresholds | Owner baseline; analysis action items | They described a normal day |
| `harness-situation-alerts`: "system blind" alerts out of scope | Source freshness is in scope, as a reason to skip a detector and a line in the header — not as a new alert kind | Detectors were reading dead sources as silence |
| `harness-situation-alerts` / `commitment-insight-noise`: reply-need classified at sync | Stays in the reasoner, with explicit failure status | Already built there; the failure mode is what mattered |
| `harness-world-state-header`: facts hash = sources + severity | + `materialKey` + bucketed `facts` | Stale numbers between full runs |
| `commitment-insight-noise`: retire on first miss; cuts retire the losers | Retire after two clear runs of an `ok` detector; cuts happen at read time | Failure and ranking both looked like resolution |
| `commitment-insight-noise`: `notified_at` means pushed once, ever | Once per episode | A reopened card after a real change deserves one notice |
| `harness-agent-integration`: "run now" button out of scope | Added, in diagnostics only | Needed to verify a fix without waiting an hour |
| `agent-episodes`: per-person downgrade out of scope | Unchanged; `harness_mutes` is an explicit owner action | — |
| `harness-world-state-header`: event-driven indexing out of scope | Unchanged | — |

## Rollout

1. **Stop the harness lying.** A, B, D, E; from G: `unpaid_invoice`, `reply_backlog`, the email rules, `priority_neglected` key; `personSignals` fix; the push stamp rule and quiet hours from J; the replay tool from M. The widget gets only the stale / degraded line. Before deploy: run the replay on a fresh production copy and attach its output, including the migration count, to the report.
2. **Close the loop.** F, the rest of G (registry, shadow, the rewritten detectors), K, L.
3. **See where the owner talks.** C, H, the rest of J, then I.
4. **New insights** — separate spec.

Measured on production for 30 days after phase 2:

| Metric | November | Target |
|---|---|---|
| Useful rate across live `insight` kinds | 10 acted of about 125 cards | ≥ 40% |
| Cards shown, left 48 h, then closed by the system | 107 expired untouched | < 10 |
| Live cards stating something false in the source data | at least 2 (quotes) | 0 |
| Runs with an unrecorded outcome | all | 0 |
| Pushes between 22:00 and 07:00 | possible every hour | 0 |

## Out of Scope

- New detectors in production. Candidates for the phase-4 spec, each entering through shadow: an expired or expiring quote with no conversion and a meeting with that client ahead; the same promise made to two people or in two channels without one task; stated priority against actual meeting hours per world; a topic active in three channels in a week with no owner; channel escalation on one matter (email → Slack → WhatsApp, unanswered); one person owing the owner across several projects.
- Making detectors traverse the graph, or moving the world model to grag.
- Event-driven indexing; learned per-person suppression; automatic demotion.
- Slack mentions (the bridge flattens them to display names) — DMs only for now.
- Commitment extraction quality (November: 198 accepted, 172 dismissed) — its own spec.
- A `projects` status or archive field; RSVP status on meetings.
- Mobile UI for the new actions.
- The security findings from the same review (unauthenticated `/api/analyze`, the Google and Slack OAuth routes, published ports, fail-open cron secret) — separate spec.

## Decided by the owner (2026-11-30)

- "טיפלתי" closes the underlying commitment by default.
- Cooldowns of 14 days, 30 for person-relationship cards and 7 for queue cards are accepted.
- Quiet hours and the daily push budget are settings, with the defaults above.
- Personal commitments may reach `attention`, never `urgent`.
- A tax invoice counts as paid only when a receipt was issued for it.
- 72 hours is the tolerance for the Mac-bridge sources.

## Open Questions

1. **Spend spike.** Which categories are transfers and should be excluded (credit-card settlement, brokerage)? The detector stays in shadow until this is answered.
2. **`project_gone_quiet`.** Is the priority / activity filter enough without a project archive field? To be judged from the phase-1 replay.
3. **Why colleagues met weekly read as silent.** Possibly calendar invitees not linked in `meeting_people`. To be answered by the phase-1 replay before `silent_before_meeting` leaves shadow.
