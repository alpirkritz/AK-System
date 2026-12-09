# Spec — GCP Cost Watch (daily cost digest + anomaly flag)

> **Slug:** `gcp-cost-watch`
> **Status:** DRAFT — waiting for Alpir's approval (no code written)
> **Stack:** `next-trpc-monorepo`
> **Precedent:** `docs/specs/notion-release-notes-listener.md` (same Notion-polling cron pattern)

## Goal

Every morning Alpir gets **one** message (push + WhatsApp) with yesterday's GCP cost, and a red flag at the
top of that same message when the cost is anomalous. Source: the Notion database "GCP Daily Cost Tracking"
(`42a1f239094381bc8c56deb2084f00de`). The whole feature is **deterministic — no LLM**.

## Why deterministic (decision, 2026-12-09)

Detection is arithmetic (median / ratio), must be reproducible, and an LLM call every day would itself show up
as Vertex AI cost — the very thing being monitored. The message is a fixed template. An optional LLM
"why did it jump" line is explicitly **out of scope** for v1 (see Out of scope).

## What the data looks like (verified on the CSV export, 2026-11-26 → 2026-12-09)

- Schema is **fixed**; **rows** are added over time, one per `(Date, Project, Service)`.
  Columns used: `Key` (`YYYY-MM-DD|project|service`, stable id), `Date`, `Project`, `Service`, `Cost`
  (gross), `Credits` (negative, offsets Cost), `Net Cost` (what is actually paid), `Last Synced`.
- Rows are **updated in place** by the sync (Last Synced moves) — never trust a stored total, recompute.
- **Gross vs net differ massively.** Credits cover almost everything; only Mistral OCR is paid
  (net ~₪0–35/day). Gross went from ~₪100–150/day to ~₪300–500/day starting 2026-12-01
  (Vertex AI ~₪15–30 → ~₪100–245, Cloud Run ~₪40–50 → ~₪108–160, Compute ~₪25 → ~₪50–80).
- New services appear as new rows over time (BigQuery 12-02, Cloud Build 12-03, Document AI 12-07,
  extra projects 12-07). Many rows are ₪0.00.
- The latest day is **partial** and net (Mistral) arrives late.
- Sync to Notion runs ~09:00–09:07 daily.

## User stories

- As Alpir, I get one message each morning with yesterday's gross cost, net cost and month-to-date.
- As Alpir, I see a 🔴 flag in that same message when something jumped, with the reason in one line.
- As Alpir, gross usage is the headline even when credits cover it, so I notice before credits stop covering it.
- As Alpir, a new service/project appearing is flagged without anyone maintaining a service list.
- As Alpir, a multi-day elevated level is reported as "ongoing since X", not as a fresh spike every day.

## Design

### Trigger and timing
`GET|POST /api/cron/gcp-cost-watch` (CRON_SECRET bearer, same shape as `notion-release-notes`).
Crontab (server clock is UTC): **once a day at 07:30 UTC** (09:30 IST in winter, 10:30 in summer — after the
~09:00 IST Notion sync), plus a retry at 08:30 UTC that is a no-op when the digest was already sent (decision
2026-12-09: don't poll all day on the 1 GB box). Once-per-day guard: `wasNotificationSentToday` on the
`gcp_cost_watch` preference (no table of our own).

### Data read
Resolve the DB through a new `NotionDbType` `gcp_costs` (precedent: `release_notes` in
`notion-tasks-sync.ts` / `NOTION_ACCOUNTS`). Query rows for the last 45 days by `Date`, paginate, **dedupe by
`Key`** (the export showed each row once per day but rows are updated in place). Read columns by **name**.
The Notion integration must be shared with this database (manual step — see Open questions).

### Evaluation day = yesterday
"Yesterday" in `TIMEZONE` (default `Asia/Jerusalem`). Today is never evaluated (partial). Yesterday is labelled
**"ראשוני"** when any of its rows was last synced less than ~24h after the day ended.

### Aggregates
- `grossByDay[d] = Σ Cost`, `netByDay[d] = Σ Net Cost` (parse `₪`, commas, sign).
- Per-service series `grossByDayService[d][service]`, per-project likewise.

### Detectors (all run daily; any hit ⇒ 🔴)
1. **Spike (total and per service).** `yesterday ≥ 1.5 × median(previous 14 days)` **and**
   `yesterday − median ≥ ₪50` (service-level: `≥ ₪20`). Needs ≥ 7 days of history, else skipped.
   Backtest on the export (history starts 11-26, so ≥7 prior days exist only from 12-03): 12-03 (4.0×), 12-04,
   12-05, 12-06 (1.6×) fire; 12-07 is quiet; 12-08 (₪498, highest day yet) fires again at 1.55× because the
   12-day baseline still holds the old low level. 12-01/12-02 are not evaluated (insufficient history).
2. **Level shift.** `mean(last 7 days) ≥ 1.5 × mean(previous 28 days)` (uses what history exists: ≥5 days in each
   window and ≥12 days total). Message wording: "הרמה עלתה פי X מאז <date>" — covers the case the median "forgets" the jump.
3. **New service / project.** Service or project with no row of cost > 0 in the previous 14 days and
   yesterday cost ≥ ₪5. Rows at ₪0.00 never count.
4. **Net-cost guard.** `net(yesterday) ≥ ₪30` ⇒ 🔴 (net lags, so also compare with the day before: the guard
   is evaluated on `max(net[d-1], net[d-2])` ≥ ₪30 to catch late-arriving Mistral rows). This is the "credits
   stopped covering it" tripwire.

Thresholds are constants in one config object (`GCP_COST_WATCH_CONFIG`), overridable via env later, so tuning
needs no logic change. **Defaults above are proposals — see Open questions 1–2.**

### Anomaly continuity (stateless)
No stored state. The day before is re-evaluated from the same Notion rows (recursively, up to 14 days); if it was
flagged, wording becomes "נמשכת מאז <sinceDate>" instead of "חריגה חדשה". The flag is still shown every day it holds.

### Delivery
The message is sent to the WhatsApp **group `120363430098695351@g.us`** via `sendBridgeGroupText` (override:
`GCP_COST_WHATSAPP_GROUP_JID`), gated by the `gcp_cost_watch` WhatsApp channel preference. The bridge only sends to
groups listed in its `WHATSAPP_ALLOWED_GROUP_JIDS` — this JID must be there (server env, manual). Alpir also gets
the same text as push / in-app (never via the self-chat). Group-send failure ⇒ nothing is marked sent ⇒ the 08:30
UTC retry tries again; a push failure after a successful group send is only logged (no duplicate group message).

**Channels are independent** (Settings ▸ Notifications ▸ "עלויות GCP — סיכום יומי"): the *WhatsApp* switch controls
the group message, the *Push* switch controls the device push. Push off + WhatsApp on ⇒ group only (the message
still lands in the in-app notifications list, silently); WhatsApp off + Push on ⇒ push only. Both off, or the type
disabled ⇒ nothing is sent.

### Message (single message, Hebrew, WhatsApp formatting, `typeId: 'gcp_cost_watch'`)
Wording (2026-12-09): "שימוש כולל" (gross) · "מכוסה בקרדיט" (gross − net) · "תשלום אמיתי" (net). The words
ברוטו/נטו are not used. WhatsApp `*bold*` / `_italic_`, one fact per line, thousands separators, no tables.
```
☁️ *עלויות GCP — אתמול (8.12)*

🔴 *חריגה בעלות*                      ← only on an anomaly (max 2 bullets)
• נמשכת מאז 1.12 · העלות היומית גבוהה פי 1.5 מהרגיל (חציון ₪321). Vertex AI ו-Cloud Run מובילים את העלייה.
• הרמה עלתה פי 2.9 מאז 1.12 ונמשכת

💰 *₪498* שימוש כולל
🎁 ₪476 מכוסה בקרדיט
💳 *₪21* תשלום אמיתי

📊 *הכי יקרים*
• Vertex AI — ₪214
• Cloud Run — ₪159
• Compute Engine — ₪52

📅 *מתחילת החודש*
₪3,272 שימוש כולל · ₪96 תשלום אמיתי

_נתון ראשוני, עשוי להתעדכן_            ← only while the day's rows were synced <24h after it ended
```
Other reason bullets: `שירות חדש: Cloud Document AI API — ₪25`, `פרויקט חדש: …`, `קפיצה ב-Vertex AI: ₪315 — פי 2.1 מהרגיל`,
`תשלום אמיתי ₪35 — הקרדיט אולי לא מכסה`. Missing day: title + `🔴 *אין נתונים לאתמול — הסנכרון ל-Notion לא רץ?*`.
Month-to-date is summed from the same rows (not the DB's `Month To Date` columns, which are net-only).

### Edge cases
- < 7 days of history → send the plain digest with no detectors, say "אין עדיין מספיק היסטוריה".
- Missing day (no rows for yesterday) → send "אין נתונים לאתמול — הסנכרון לא רץ?" with 🔴.
- Notion read fails → in-app notification (like release-notes failure handling), no WhatsApp noise; retried
  by the next cron tick for 3 hours (same-day guard prevents double send once it succeeds).
- Currency is read from the `Currency` column; if not ILS, show the code instead of `₪`.

## Data model changes

**None — no new table.** The cron reads the Notion database directly on every run (decision 2026-12-09: "אני לא רוצה
טבלה נפרדת, תקרא ישר מנושן"). Once-a-day guard = the existing `notification_preferences.last_sent_at` via
`markNotificationSent` / `wasNotificationSentToday`. Only additions: notification type `gcp_cost_watch` in
`NOTIFICATION_TYPES` (`category: 'cron'`, `schedulable: false`, push + WhatsApp on by default).

## tRPC / API

- Service `packages/api/src/services/gcp-cost-watch.ts`: pure functions `evaluateCosts(rows, config)`
  → `{ day, gross, net, byService, flags, reasons }` and `formatMessage(result)`, plus a thin
  `runGcpCostWatch(deps)` wrapper (Notion read + send), mirroring the `runReleaseNotesListener(deps)` DI style
  so it is unit-testable without Notion.
- No tRPC procedure (same as the release-notes listener): the cron route calls the service directly.
  Manual dry-run via `POST /api/cron/gcp-cost-watch?dry=1` (evaluates, returns the message, sends/saves nothing);
  `?force=1` ignores the morning window and the once-a-day guard.
- Cron route: `apps/web/src/app/api/cron/gcp-cost-watch/route.ts`; crontab line in `deploy/crontab.example`.

## UI surface

None required for v1. (A manual "run now / dry run" button on `/settings/notifications` is possible later;
out of scope here.) UI Designer review is therefore **not** needed.

## Tests (Dev Tests Agent)

Vitest on the pure functions using fixtures built from the real export (the 2026-11-26 → 12-09 rows):
- spike fires on 12-01/12-02/12-03 and not on 12-05..12-08;
- level shift fires on 12-08 vs the November baseline;
- new-service fires for Document AI on 12-07 but not for ₪0.00 rows;
- net guard uses `max(d-1, d-2)`;
- partial/"ראשוני" labelling; < 7 days history; missing yesterday; dedupe by `Key`;
- `₪`/comma/negative parsing; message has ≤ 2 reason lines and no tables.
No Playwright (no user-facing flow).

## Out of scope

- LLM "why" explanation (would need logs/git context, not just Notion rows) — possible v2, only on flagged days.
- Writing back to Notion, budgets / `Daily Budget` and `Over Budget` columns (empty in the data today).
- Reading GCP Billing directly (BigQuery export) — Notion DB is the source for v1.
- Per-service custom thresholds, a UI for editing thresholds.

## Open questions

1. Spike thresholds: **×1.5 and ₪50** (service-level ₪20) — keep, or more sensitive?
2. Net guard: **₪30/day** — keep, or ₪50?
3. Share the Notion database with the app's integration (the token in `NOTION_ACCOUNTS`) and add its id as
   `gcp_costs` — a manual step on Alpir's side; also confirm which workspace/account it lives in.
4. Should the message also go to the in-app notifications list? (default: yes, via `pushAssistantMessage`.)
