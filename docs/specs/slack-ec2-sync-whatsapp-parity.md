# Slack from EC2 (session sync) + Slack behaves like WhatsApp

> **Slug:** `slack-ec2-sync-whatsapp-parity`
> **Status:** Implemented on branch `feat/slack-ec2-sync` (2026-12-01), **not deployed**: Alpir deploys only when he says so.
> **Last Updated:** 2026-12-01
> **Builds on:** `ms365-outlook-connector` (EC2 Slack session), `local-chat-cache-ingest`, `slack-capture-indicator`, `whatsapp-group-insights`, `whatsapp-dm-capture`

## Goal

Slack is connected on EC2 all the time (the SSO session in `sso_connections`, kept alive by
`/api/cron/connectors-refresh`). Today that session is only used for a heartbeat, manual search and
confirmed sends. Every stored Slack message still comes from the Mac bridge reading the Slack
desktop cache. That cache only holds recently opened conversations (363 messages in total on
2026-12-01). The server also drops channels Alpir did not post in, links almost no members to
People, and gives Slack messages no person or group meaning in the harness.

This spec does two things:

1. **Read Slack from EC2.** A server cron reads Alpir's own conversations through the session. The
   Mac bridge becomes optional.
2. **Treat Slack like WhatsApp.** Channels and group DMs are *groups*: they are stored, summarized,
   can be watched, and show up in insights. Slack users are *people*: each is linked to a contact,
   and their DMs and messages show on the person card and in the harness graph.

## Feasibility probe (2026-12-01, from EC2, read-only, live session)

| Method | Result | Use |
|---|---|---|
| `auth.test` | ✅ | heartbeat (already used) |
| `client.counts` | ✅ 67 channels, 55 DMs, 3 group DMs | **list Alpir's own conversations** (web-client endpoint, undocumented) |
| `conversations.history` (DM + channels) | ✅ `has_more` paging | incremental message pull |
| `conversations.replies` | ✅ | thread replies |
| `conversations.info` | ✅ `is_im` / `is_mpim` / name | conversation kind + name |
| `users.info` | ✅ with email + real name | member profile → People link by work email |
| `users.list` | ✅ | member directory (paged) |
| `search.messages` | ✅ but org-wide: 32k msgs/7d, `is:dm` 174/7d | fallback / gap check only, **not** the feed |
| `conversations.members` | ❌ `enterprise_is_restricted` | group DM members come from message authors + cache `memberIds` |
| `users.conversations`, `users.counts`, `conversations.list` | ❌ `enterprise_is_restricted` | not used |

Risk: `client.counts` is the web client's own endpoint, not a documented API. If Slack changes or
blocks it, we still have every conversation id we've already seen (in `slack_channels`), and new
ones show up through `search.messages` `is:dm` or the Mac cache bridge.

## User stories

- As Alpir, Slack messages from all my DMs, group DMs and channels reach the app every 15 minutes
  even when my Mac is closed.
- As Alpir, `/people/<id>` shows that person's recent Slack DMs and their messages in shared
  channels, the same way it shows WhatsApp.
- As Alpir, on `/settings/slack` I see my Slack conversations as groups (channels + group DMs),
  pick which ones I watch, and set summary times like WhatsApp groups.
- As Alpir, Slack members are linked to my contacts automatically by work email where possible. The
  "אנשים מסלאק" list suggests a contact for the rest, and I confirm with one click.
- As Alpir, Hugo's morning briefing, group digest and "what's happening" answers include Slack
  groups next to WhatsApp groups.
- As Alpir, the harness sees who said what on Slack: "reply owed", "chased on two channels" and
  relationship signals use Slack as well.

## Acceptance criteria

### A. EC2 sync (`/api/cron/slack-sync`, every 15 min)
- Given the Slack connection is `connected`, when the cron runs, then it calls `client.counts`,
  upserts every conversation into `slack_channels` (kind from `conversations.info` for new ids:
  `dm` / `group_dm` / `channel`), and for each **enabled** conversation pulls
  `conversations.history` with `oldest = last stored ts` (paged, capped per run), plus
  `conversations.replies` for threads that changed.
- Messages are stored through the existing `ingestSlackMessage` (idempotent on channel + ts), so the
  Mac bridge and the EC2 sync can run side by side without duplicates.
- Unknown author ids are resolved with `users.info` (cached in `slack_members`, refreshed at most
  daily) and go through the existing auto-link (`autoLinkMember`).
- First run per conversation backfills 30 days (WhatsApp retention window), then incremental.
- Rate limits: stays under Slack tier-3 (~50 calls/min), honours `Retry-After`, resumes next run.
- On auth failure the connection is flagged `needs_login` (existing `withSlack`) and the harness
  source `slack` is marked failed. On success `markSourceOk(db,'slack')`.
- After storing, it runs the existing Slack commitment scan (same as the ingest route).

### B. Groups like WhatsApp
- Defaults: DMs, group DMs and every channel are watched, except broad org-wide channels (see
  Decisions §2). Broad ones are listed as "not watched" and can be turned on. After the one-shot
  pass, existing toggles are never overwritten.
- `/settings/slack` gets a groups list like `/settings/whatsapp`: name, kind, last activity, watched
  toggle, priority, summary times, keywords. These reuse the existing `slack_channels` columns
  (`enabled`, `fomo*`, `keywords`) plus new `priority` and `summary_times` columns.
- Slack daily digest: a separate scheduled digest (`slack_daily_digest`, default 18:30) of
  today's activity in watched Slack conversations. It reuses the WhatsApp digest model and renderer
  with a Slack title and prompt, and goes to notification + push (+ WhatsApp/Telegram if chosen).
- Retention: the existing daily retention cron also deletes Slack messages older than 30 days.

### C. People
- Auto-link order (existing): existing link → work email (`users.info` email ⇄ person email / learned
  `email` identity from the Outlook mail bridge) → unique exact name/alias.
- New: the "אנשים מסלאק" list shows a **suggested contact** (fuzzy name / Hebrew–English
  transliteration / same email domain + name) with a one-click "קשר" button. A suggestion never
  links by itself.
- Person card: the Slack line shows recent snippets (DMs both directions, plus the person's own
  messages in shared groups) in the same component and limits as WhatsApp snippets. *(This changes
  the `slack-capture-indicator` decision "counts only" — see open questions.)*

### D. Harness
- `harness-context` adds `MENTIONED_IN` edges from `person` to `slack_signal` for messages whose
  author is linked, and for DM messages the counterpart, the same as WhatsApp DM edges.
- `slack_signal.attrs.channel` becomes `dm` / `group_dm` / `channel` (today always `channel`).
- Group-level behavioral digests: channels and group DMs produce group insights (like
  `whatsapp-group-insights`). Person-level tags still come only from DMs.

## Data model changes

`schema.pg.ts` first, mirror in `schema.ts`, add SQLite bootstrap in `database/src/index.ts`:

- `slack_channels`: add `priority integer not null default 0`, `summary_times text`,
  `last_synced_ts text` (newest stored `slackTs`, the incremental cursor), `last_activity_at integer`.
- `slack_members`: add `profile_fetched_at text`.
- No new tables. Note: production already has `slack_members` and the extra `slack_channels`
  columns from earlier work. Check prod columns before writing the migration so `db push` doesn't abort.

## tRPC API

- `slack.listGroups({ kind?: 'channel'|'group_dm', watched?: boolean })` → groups with last activity + counts
- `slack.updateGroup({ channelId, enabled?, priority?, summaryTimes?, keywords? })` (extends `updateChannel`)
- `slack.syncNow()` → runs the EC2 sync once, returns `{ conversations, stored, members }`
- `slack.listMembers` gains `suggestion: { personId, name, reason } | null`
- `people.context` (person-context) gains `slackSnippets: SlackSnippet[]` alongside `slack`
- Cron route: `POST /api/cron/slack-sync` (bearer `CRON_SECRET`), added to the EC2 crontab

## UI surface

- `/settings/slack`: status says "מחובר דרך EC2 · סונכרן לפני X דק׳". The Mac bridge is shown as a
  secondary source. New "קבוצות" section (mirrors `/settings/whatsapp`). "אנשים מסלאק" gets
  suggestion chips.
- Person card (`PersonContextCard`): Slack snippets block like WhatsApp.
- RTL, dark theme, `.btn`/`.input`/`.card`. Needs a UI Designer pass.

## Tests

- Vitest: sync service with a mocked Slack client (counts → info → history paging → replies →
  users.info), idempotency with cache-bridge ingest, rate-limit retry, needs_login path, default
  enable rules, member suggestion ranking, harness edges for linked authors / DM counterparts.
- Playwright: groups list toggle + suggestion link flow on `/settings/slack`; Slack snippets on a
  person card (seeded).

## Known limits

- A new reply on a thread whose parent is older than the 3-day lookback is not picked up
  (`client.counts` gives no per-thread signal we use). The Mac cache bridge still covers those
  while it runs.
- Group DM members come from `conversations.info.members` (works for mpims). Channel membership
  isn't available (`conversations.members` is Grid-restricted), so channel messages attach to
  their author only.
- `client.counts` is the web client's own endpoint; see Risk above.

## Out of scope

- Sending from groups (already exists as confirmed `prepareSlackSend`).
- Org-wide channels Alpir isn't in (search returns 32k msgs/week; not wanted).
- Teams.
- Turning the Mac bridge off. That comes later, once the EC2 sync has run cleanly for a week.

## Decisions (Alpir, 2026-12-01)

1. Person card shows Slack **message snippets** like WhatsApp (replaces the "counts only" rule of `slack-capture-indicator`).
2. Watch **all channels by default**, except broad org-wide ones (Slack `is_general`, and names like
   general / random / announcements / all-* / everyone / company / org-wide). Existing rows get this
   once: a one-shot pass enables every non-broad channel. After that the user's toggle wins.
3. First-run backfill: 30 days (matches retention).
4. **Separate Slack digest** (`slack_daily_digest`, its own schedule), not merged into the WhatsApp one.
