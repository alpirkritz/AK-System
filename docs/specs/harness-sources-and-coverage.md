# Harness Phase 3 — know what you can see

> **Slug:** `harness-sources-and-coverage`
> **Status:** v1, approved for implementation by the owner on 2026-11-30 ("develop the two harness items"). Implemented on `feat/harness-phase3`, not deployed. Verdict, replay and the parts left out: `reports/harness-sources-and-insights.md`.
> **Last Updated:** 2026-11-30
> **Baseline:** `origin/main` @ `cc99b81` (release 18; `harness-hardening` phases 1 and 2 are in production)
> **Supersedes:** phase 3 of `docs/specs/harness-hardening.md` (its sections C, H, I and the unbuilt part of J). That text stays as history; where the two differ, this one is current. "What changed since" lists the differences.

## Goal

After phases 1 and 2 the harness no longer lies about its own state: a failed detector does not look like a solved problem, and a closed card can come back. What it still cannot tell is whether its **inputs** are alive. A WhatsApp bridge that stopped three days ago reads as three days of silence from everyone. A person the owner talks to on Slack reads as someone the owner never talks to. This phase makes every detector know which sources it depends on and how fresh they are, makes "silence" mean silence on a channel the harness can actually see, finishes the delivery rules, and shrinks the graph to what something reads.

It adds no new insight. Two shadow detectors (`silent_before_meeting`, `unanswered_thread`) get the last thing they are waiting for before the owner can judge them.

## Evidence (production, 2026-11-30)

| Observation | Data |
|---|---|
| The harness runs and records itself | First run on release 18: 19 detectors, all `ok`, 57 seconds, 23 cards created, no push. Index runs every few minutes, all `ok`. |
| Nothing records whether a source is alive | No sync writes a "last succeeded" stamp. `email-sync` returns `accountErrors` and nothing stores them. |
| Slack is real contact data that `loadAttention` ignores | 813 Slack messages, 42 DM channels, 53 people linked to a Slack id, one member marked as the owner. `loadAttention` reads meetings, recordings, WhatsApp and mail only. |
| Teams has no data | `teams_messages` is empty. The ingest route exists; nothing has arrived. |
| `silent_before_meeting` cannot be judged yet | One card in a 30-day replay, against 64 in production in November under the old rule. Without Slack it calls people silent whom the owner wrote to yesterday. |
| 43 people have a meeting in the next week | For how many the harness can see a messaging channel is unknown — nothing computes it. |
| The slowest detector is the one that loads attention | `silent_before_meeting` 9.5 s of a 57 s run; `cooling_with_open_loop` 3.8 s. Both call `loadAttention` separately. |
| Push candidates are cut like the widget | `pushHarnessInsights` reads the list after one-card-per-person and the ceilings. An urgent card that loses to another card about the same person is never pushed. |
| The graph still carries dead weight, and its declared shape is wrong | `TRIGGERED_SPEND` edges and `nodesInWindow` have no reader. The indexer writes 14 node kinds and 9 edge kinds; `HARNESS_NODE_KINDS` lists 8 and `HARNESS_EDGE_KINDS` lists 5 (missing: `analysis`, `group`, `memory`, `project`, `task`, `topic`; `ABOUT`, `ANALYZES`, `BELONGS_TO`, `MEMBER_OF`). Nodes and edges are never deleted. |
| Cards do not link to themselves | A push opens `/`. The owner has to find the card. |

## What changed since `harness-hardening` was written

1. **Teams is conditional.** The original text counts Teams as contact. With no Teams data, this spec builds the Slack channel now and specifies Teams so that it switches on by itself when the first message arrives (section B).
2. **`not_configured` becomes a real detector status** (phase 1 left it as a note on one detector).
3. **`loadAttention` is loaded once per run** and shared, because two detectors pay for it twice.
4. **Mutes, modes, the diagnostics page and the per-person cards exist.** Sections here add to them instead of introducing them.
5. **Push eligibility must ignore the read-time cuts** — found while building phase 1.
6. **`closedMaterialKey` pruning** was deferred twice and is specified here.
7. **`project_gone_quiet` and `cooling_with_open_loop` did not fire once in the phase-2 replay.** That is recorded as a question, not fixed here.

## Design principles

Carried over: three answers, not two; absence of data is not absence of contact; every run leaves a record; what is written and never read is removed. Added:

- **A detector is as fresh as its stalest required source.** If that is too old, the detector answers "unknown" and says which source.
- **Coverage is per person and per channel.** "The harness can see WhatsApp" is not a fact; "the harness can see WhatsApp with Dana" is.
- **A capability that has no data yet is `not_configured`, not broken and not clear.**

## User Stories

- As the owner, when the WhatsApp bridge has been down for two days, I want the harness to say so, and to stop telling me people went quiet.
- As the owner, I want "went quiet" to count Slack, where I talk to most colleagues.
- As the owner, on a person's card I want to see which channels the harness can see for them, and to be told plainly when it can see none.
- As the owner, I want a push to open the card it is about.
- As the owner, I want one digest a day for things that need attention, and an immediate push only for urgent ones.
- As Hugo, I want to know which sources are stale before I say someone has not written.
- As a developer, I want the graph to hold only what some code reads.

## Acceptance Criteria

### A. Source freshness

- [ ] Sources: `whatsapp`, `gmail`, `outlook_mail`, `slack`, `teams`, `calendar`, `notion`, `bank`.
- [ ] A new service `harness-sources.ts` exposes `markSourceOk(db, source, at)`, `markSourceFailed(db, source, error, at)` and `readSources(db, now)`. State is stored in `user_settings.harness_source_stamps` as JSON `{ [source]: { lastOkAt, lastAttemptAt, lastError } }`.
- [ ] Each sync writes its stamp where the sync itself ends, success or failure:

| Source | Written by |
|---|---|
| `calendar` | `/api/cron/calendar-sync` |
| `gmail` | `/api/cron/email-sync`, per account: an account in `accountErrors` marks `gmail` failed with that account named |
| `outlook_mail` | `/api/work-comms/mail/ingest` |
| `slack` | `/api/work-comms/slack/ingest` and `/api/slack/events` |
| `teams` | `/api/work-comms/teams/ingest` |
| `whatsapp` | `/api/whatsapp/dm/ingest`, `/api/whatsapp/messages/ingest`, and `/api/cron/whatsapp-health` when the bridge reports connected |
| `notion` | `/api/cron/notion-sync` |
| `bank` | `/api/cron/bank-sync` |

- [ ] A source is **stale** when `lastOkAt` is older than its limit, and **never seen** when it has no `lastOkAt` at all.

| Source | Limit |
|---|---|
| `calendar`, `gmail`, `notion` | 6 h |
| `whatsapp` | 24 h |
| `outlook_mail`, `slack`, `teams` (Mac bridge) | 72 h |
| `bank` | 7 days |

- [ ] The registry gains `requires: Source[]` and `optional: Source[]` per kind:

| Kind | `requires` | `optional` |
|---|---|---|
| `silent_before_meeting`, `cooling_with_open_loop` | `calendar` | `whatsapp`, `gmail`, `outlook_mail`, `slack`, `teams` |
| `unanswered_thread` | `calendar`, and at least one of `gmail` / `outlook_mail` | — |
| `reply_backlog` | — | `gmail`, `outlook_mail`, `whatsapp`, `slack` |
| `calendar_overload`, `meeting_no_followthrough` | `calendar` | — |
| `spend_spike_vs_meetings` | `bank` | — |
| `notion_world_disagreement` | `notion` | — |
| all others | — | — |

- [ ] A detector whose required source is stale returns `skipped_dependency` with the source named. Its cards are not retired (already true for that status).
- [ ] A detector whose required source was **never seen** returns `not_configured`. `not_configured` never makes a run `partial`, never counts toward "degraded", and never retires a card.
- [ ] An optional source that is stale or never seen does not stop the detector. The detector must not use that channel as evidence of silence, and `reply_backlog` says in its body which channels it could not check ("לא נבדק: Slack").
- [ ] `reply_backlog` is `truncated` when an optional source it normally counts is stale, so a shorter list is not read as the backlog shrinking.
- [ ] The run row's detector entry gains `sources: { [source]: 'ok' | 'stale' | 'never' }`.

### B. Contact coverage

- [ ] `loadAttention` also reads:
  - **Slack DMs**: messages in `slack_channels.kind = 'dm'` whose other member maps to the person through `person_external_ids` (`provider = 'slack'`). Both directions count as contact; channel `slack`. Group DMs and channels do not.
  - **Teams**: inbound by `from_email` matching a person's email; both directions in a one-to-one chat (`teams_chats.chat_type`, with the value the bridge sends — to be confirmed from the first real payload) whose single other member name matches exactly one person. Channel `teams`. While `teams_messages` is empty the source is `never seen` and this code path does nothing.
- [ ] `ContactChannel` becomes `'meeting' | 'whatsapp' | 'whatsapp_group' | 'recording' | 'email' | 'slack' | 'teams' | 'manual'` in the service **and** in `packages/types/src/relationship.ts` (the two differ today).
- [ ] `PersonAttention.coverage` is the list of messaging channels that are both:
  - **addressable** for this person — `email`: an email on file or an `email` external id; `whatsapp`: a WhatsApp link (`capture_whatsapp` or stored DM messages); `slack`: a Slack external id; `teams`: an email or a unique name match; and
  - **fresh** — the source is within its limit (section A).
- [ ] `PersonAttention.blindChannels` is the list of channels that are addressable but stale, with the source's `lastOkAt`.
- [ ] A silence claim about a person (`silent_before_meeting`, the "quiet" reason of `cooling_with_open_loop`, `quietDays` on the relationships page) requires **at least one covered messaging channel, or at least three meetings with the person in the last 180 days**. Otherwise:
  - no card is produced;
  - the person's card shows "אין ערוץ מתועד" instead of a number of quiet days;
  - Hugo's person context says the same and does not state a last-contact date as "last contact".
- [ ] When coverage exists but a channel is blind, the silence claim is still allowed only if the gap is measured from a covered channel, and the card body ends with "(לא נבדק: {channel})".
- [ ] `loadAttention` is called once per reasoner run for the union of the people the detectors need, and passed to them through the detector context.

### C. Delivery

- [ ] **Push eligibility ignores the read-time cuts.** `pushHarnessInsights` selects from every open live card: `urgent` of any kind; `attention` only for the situation kinds. The widget's one-per-person rule and ceilings do not apply. Shadow and muted cards are never pushed.
- [ ] **Urgent** cards push on the next run outside quiet hours. **Attention** cards go as **one digest a day**, on the first run at or after 09:00 local (or the end of quiet hours if later). `user_settings.harness_digest_sent_on` holds the local date. The daily ceiling counts the digest as one.
- [ ] Hugo is not run for `harness_insight` when that notification type is disabled; nothing is stamped as notified in that case.
- [ ] When routed, Hugo receives for each card: id, kind, title, body, sources. The notification URL is `/?insight=<id>` for one card and `/?insights=open` for several.
- [ ] The widget reads `?insight=<id>`: it expands the list if needed, scrolls to the card and outlines it for a few seconds. An id that is no longer open shows "התובנה הזו כבר נסגרה" once.
- [ ] The world-state header, the morning brief and meeting prep leave out behavioral cards that carry quotes; only the weekly narrative may appear. The brief does not repeat cards already in the header of the same prompt.
- [ ] The header gains one line when any source is stale: "מקורות לא מעודכנים: WhatsApp (לפני 3 ימים)". Hugo is told not to say that someone "has not written" on a stale channel.
- [ ] `get_harness_insights` applies the severity filter in the query with the router's meaning (minimum severity), and returns `{ state, lastReasonedAt, staleSources }` beside the list.

### D. World model

Decision unchanged: detectors read source tables; the graph is a read cache for agents and the person view.

- [ ] A full index **reconciles**: nodes and edges of a scope that were not seen in this walk, whose source row is gone or has left the window, are deleted. Counts go on the run row.
- [ ] Nodes and edges are written with `ON CONFLICT … DO UPDATE` (SQLite and Postgres).
- [ ] Removed as unread: `TRIGGERED_SPEND` edges and `nodesInWindow` (and its export).
- [ ] `HARNESS_NODE_KINDS` and `HARNESS_EDGE_KINDS` list exactly what the indexer writes. A test fails when the indexer writes a kind that is not listed.
- [ ] Meetings are indexed 30 days back and 14 forward. Every capped query has an explicit `ORDER BY`; a cap that was hit is recorded on the run as `capHit` for that scope.
- [ ] Per-scope index stamps in `user_settings.harness_scope_stamps`; the header and diagnostics report the oldest scope.
- [ ] `worldStateSummary` counts with `COUNT(*) GROUP BY kind`. `occurredAt` is a UTC ISO timestamp for every node kind.
- [ ] `closedMaterialKey` is pruned on each full run: ids whose entity no longer exists (deleted commitment, meeting, project, invoice) are removed, so the `threshold` rule compares against what is real.

### E. Diagnostics and person card

- [ ] `/settings/harness` gains a **מקורות** table: source, last success, last attempt, last error, state (תקין / לא מעודכן / לא חובר), and which insight kinds depend on it.
- [ ] The kinds table shows, for a kind that is currently skipped, the source that is holding it.
- [ ] `PersonContextCard` shows a coverage line: the covered channels as small labels, blind channels greyed with "לא מעודכן", or "אין ערוץ מתועד".
- [ ] The widget's stale / degraded line names the stale sources when that is the reason.

### F. Tests

- [ ] Source stamps: success, failure, per-account Gmail failure; stale and never-seen by limit.
- [ ] A detector with a stale required source is `skipped_dependency` and retires nothing; with a never-seen required source it is `not_configured` and the run stays `ok`.
- [ ] `reply_backlog` with Slack stale: Slack conversations are not counted, the body says so, and the detector is `truncated`.
- [ ] Coverage: a person with only a Slack id and a fresh Slack source is covered; the same person with Slack stale is not; a person with no channel and five meetings is covered by the meeting rule; a person with no channel and one meeting is not, and produces no silence card.
- [ ] A Slack DM yesterday prevents `silent_before_meeting` for that person.
- [ ] Teams: with an empty table nothing changes; with one one-to-one chat and a unique name match the message counts as contact.
- [ ] Push: an urgent card hidden by one-per-person is still pushed; attention cards go once a day; a disabled notification type runs no agent and stamps nothing; the deep link carries the id.
- [ ] Reconcile deletes the node and edges of a deleted commitment and keeps the rest; `ON CONFLICT` upsert is idempotent under two concurrent index calls.
- [ ] `closedMaterialKey` pruning removes a deleted id and keeps live ones.
- [ ] Replay: `scripts/harness-replay.ts` gains `--stale <source>:<from>:<to>` to simulate an outage; the report shows that no card was retired and no silence card was opened during it.
- [ ] Playwright: opening `/?insight=<id>` scrolls to and outlines the card; the sources table shows a stale source; the person card shows "אין ערוץ מתועד".

## Data Model

Apply to `schema.pg.ts`, `schema.ts` and the SQLite bootstrap.

- `user_settings` gains: `harness_source_stamps` (text, JSON), `harness_scope_stamps` (text, JSON), `harness_digest_sent_on` (text, local date).
- No new table. `harness_runs.detectors_json` and `index_json` carry the new fields (`sources`, `capHit`, reconcile counts); they are JSON, so no column changes.

## tRPC API

All `protectedProcedure`, router `harness`.

| Procedure | Type | Change |
|---|---|---|
| `sources` | query (new) | per source: `lastOkAt`, `lastAttemptAt`, `lastError`, `state`, `usedBy: string[]` |
| `worldState` | query | adds `staleSources`, `scopes` (oldest first) |
| `detectorStats` | query | adds `blockedBy: Source \| null` per kind |
| `insights` | query | unchanged; the widget resolves `?insight=` client-side from the list it already has, and asks `insightState({ id })` when the id is not in it |
| `insightState` | query (new) | `{ id }` → `{ status }` for the "already closed" message |

`people` / `insights` routers: the person-context query returns `coverage` and `blindChannels`.

## Service changes

| File | Change |
|---|---|
| `packages/api/src/services/harness-sources.ts` (new) | stamps, limits, state |
| `harness-registry.ts` | `requires`, `optional` |
| `harness-reasoner.ts` | source gate before each detector; `not_configured` status; shared attention in the context |
| `harness-runs.ts` | `not_configured` excluded from `partial` and from "degraded" |
| `relationship-attention.ts` | Slack and Teams; `coverage`, `blindChannels`; the three-meeting rule |
| `harness-detectors.ts` | silence detectors use coverage; `reply_backlog` reports unchecked channels |
| `harness-context.ts` | reconcile, upserts, window, ordered caps, scope stamps, removed edge kind |
| `harness-header.ts`, `conversation-engine.ts` (`get_harness_insights`) | stale sources; filter; state |
| `apps/web/src/lib/harness-push.ts` | eligibility without cuts; digest; deep links; disabled type |
| each sync route listed in section A | stamp on success and failure |
| `packages/types/src/relationship.ts`, `harness.ts` | `ContactChannel`; Hebrew labels for sources and coverage |
| `scripts/harness-replay.ts` | `--stale` |

## UI Surface

Requires the UI Designer pass.

- `apps/web/src/app/settings/harness/page.tsx` — מקורות table; "blocked by" in the kinds table.
- `apps/web/src/components/HarnessWidget.tsx` — deep-link focus; stale sources named in the health line.
- `apps/web/src/components/people/PersonContextCard.tsx` — coverage line.
- `apps/mobile` — the push URL opens the dashboard at the card; no new screen.

## Rollout

1. **Sources** — A, the sources table from E, the header line from C. Deploy, then watch the table for a week before anything depends on it: a limit that is wrong shows up here as a source that is "stale" every night.
2. **Coverage** — B, the person card. Replay with `--stale` before deploy.
3. **Delivery** — C.
4. **World model** — D.

After step 2 the owner can judge `silent_before_meeting` in shadow with honest inputs. Whether it goes live is their switch in diagnostics, with at least 14 days of shadow cards to look at.

## Out of Scope

- New detectors — `harness-new-insights`.
- Slack mentions and channels as contact (the bridge flattens mentions to display names). DMs only.
- Making detectors traverse the graph; moving the world model to grag.
- Event-driven indexing.
- Alerting the owner that a source is down as its own push. It appears in the header, the widget and diagnostics; a push for it is a separate decision.
- A working type-check for the repository (about 3,500 baseline errors from the database union type).
- The 36 end-to-end tests that fail on `main`.

## Open Questions

1. **Limits.** Are 24 hours for WhatsApp and 72 hours for the Mac-bridge sources right when the Mac is closed over a weekend? Step 1 of the rollout exists to answer this from a week of real stamps.
2. **Teams.** No Teams message has ever arrived. Is the bridge expected to deliver them, or should Teams be dropped from this spec?
3. **`project_gone_quiet` and `cooling_with_open_loop`** did not fire once in the last replay. Too strict, or correctly quiet? To be read from 30 days of production after phase 2.
4. **Source-down notice.** Should a source that has been stale for more than twice its limit produce one maintenance card?
