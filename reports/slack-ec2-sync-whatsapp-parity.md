# Review — slack-ec2-sync-whatsapp-parity

**Verdict: APPROVED WITH NITS** (2026-12-01) · branch `feat/slack-ec2-sync` · not deployed

## What was built (matches spec)
- **EC2 sync** `services/slack-ec2-sync.ts` + `POST /api/cron/slack-sync` (every 15 min, crontab
  + local-cron). `client.counts` → `conversations.info` for new ids → incremental
  `conversations.history` (30-day first backfill, 3-day thread lookback) + `conversations.replies`
  → `ingestSlackMessage` (idempotent with the Mac cache bridge). Members via `users.info`
  (7-day profile TTL) → existing auto-link by work email. 400-call budget per run; cursors only
  advance after a complete pull. 429 `Retry-After` honoured in `slack-user-client`.
- **Watch defaults**: every conversation watched except broad channels (`is_general`, general /
  announcements / all-* …). One-shot pass enables existing non-broad channels
  (`user_settings.slack_watch_defaults_at`); the user's toggle wins after that. Cache-bridge
  ingest uses the same rule for new channels.
- **Separate Slack digest** `services/slack-daily-digest.ts` + `/api/cron/slack-daily-digest`,
  preference `slack_daily_digest` (default 18:30). It reuses the WhatsApp digest model/renderer
  (renderers now take an optional title). Silent on quiet days, warns when the last sync failed.
- **Retention**: Slack messages >30 days are deleted by the daily retention cron.
- **People**: `slack.listMembers` returns a suggested contact (shared resolver + Hebrew↔Latin
  consonant-skeleton match). The UI shows "אולי זה … · קשר" for a one-click link.
- **Person card**: `slack.snippets` (DMs both ways + the person's own group/channel messages) on
  the same timeline as WhatsApp and email.
- **Group insights** (like WhatsApp): `slack.insights.forGroup` (`services/slack-group-insights.ts`)
  covers summary | topics | style for any watched channel, group DM or DM, over a chosen window.
  It reuses `generateGroupInsight` (prompt now platform-aware: "work Slack conversation"),
  10-minute cache, and saves to chat. New "תובנות" tab on `/settings/slack`.
- **Person-card summary line**: `personRecommendation` takes the newest chat from WhatsApp *or*
  Slack ("התחל מהסלאק: …", "הסלאק חדש יותר מהפגישה …"). The same applies in meeting prep (no quoting).
- **Harness**: `slack_signal` now has `MENTIONED_IN` edges from the linked author and, for DMs,
  the counterpart. `attrs.channel` is `dm` / `group_dm` / `channel`.
- **Settings ▸ Slack**: EC2 sync status card + "סנכרן עכשיו"; conversations list sorted by
  activity with 7-day counts and per-group priority; the Mac bridge is labelled as a backup.
- **Schema**: `slack_channels.priority/last_synced_ts/last_activity_at`,
  `slack_members.profile_fetched_at`, `user_settings.slack_sync_last_run_at/_result,
  slack_watch_defaults_at` in both schema files + SQLite bootstrap ALTERs.

## Verification
- Live read-only probes from EC2 (2026-12-01) confirmed every Slack method used.
- Vitest: `slack-ec2-sync.test.ts` (12), `slack-daily-digest.test.ts` (3),
  `slack-group-insights.test.ts` (6); full API suite 1921/1922. The one failure (`harness-reasoner` › spend_spike_vs_meetings) also fails on `main`
  (date-dependent), so it is unrelated.
- `pnpm -r run lint` ✅ · `pnpm --filter @ak-system/web build` ✅ (both new cron routes built).
- Types: new/changed files add only the known Postgres|SQLite union cascade codes. No new
  non-cascade errors.
- UI checked in the browser on a seeded scratch DB: insights tab (up to the Gemini call; no key
  locally), Slack-based summary line on the person card, sync card, groups list (counts, priority
  badge, priority select), suggestion → one-click link, Slack snippet on the person card. No
  console or server errors.

## Nits / not done
- No Playwright spec was added and `pnpm e2e` was not run (15-min suite with ~36 baseline
  failures). The UI was verified by hand instead.
- First production run will backfill 30 days across ~125 conversations. Expect the call budget to
  cap the first 1–3 runs (by design).
