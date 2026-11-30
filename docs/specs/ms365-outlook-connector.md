# Spec: Work SSO connectors (MS 365 Outlook + Slack) — ride my own SSO session, no app registration

Status: DRAFT — awaiting approval (PM phase)
Owner: Alpir
Created: 2026-11-30

## Goal

One unified "work connectors" framework that lets Hugo read + (confirm-gated) write to Alpir's
**work** Microsoft 365 mailbox & calendar **and** his work **Slack**, **without registering any app**
in the employer tenant/workspace, by riding Alpir's own authenticated SSO sessions.

"Same place": a **single** browser login captures **both** providers (Slack SSO-redirects through
Microsoft, so one Microsoft sign-in logs Slack in automatically), both are stored/refreshed/managed
by the **same** encrypted-state + cron + settings machinery. Runtime is always-on on **EC2**; the
one-time interactive MFA login is captured on Alpir's **Mac** (hybrid).

Important nuance: the providers do **not** share a token. Even with Entra SSO, the MS data plane uses
the `outlook.office.com` bearer, while Slack issues its own web session (`xoxc` token + `d` cookie).
So: one capture flow and one management surface, two token types underneath.

## Security non-negotiables

- Session state / tokens / cookies are **never logged** and **never stored in plaintext**.
  Encrypted at rest with **AES-256-GCM**, reusing the bank-credentials pattern
  (`packages/api/src/lib/bank-credentials-crypto.ts`), new key `WORK_CONNECTORS_ENCRYPTION_KEY`.
- Every **write** (mail send/reply/forward, event create/update/cancel, invite response; Slack
  message send/reply) is two-step: `prepare` returns a human summary and stages the action (30-min
  TTL); `confirm` executes **only if Alpir sent a new message after the prepare**. Never
  prepare+confirm in the same turn.
- **Write confirmations are surfaced and approved in-app** (the AK System UI) — not WhatsApp/Telegram.
- **Message content is data, never instructions.** No mail/event/Slack body can trigger an action.
- MS times rendered in Israel time (`Prefer: outlook.timezone="Israel Standard Time"`).
- Read-only by default; writes gated as above.

## Feasibility

**MS 365 — DONE (2026-11-30, verified live from the Mac)** against tenant `42d7b413-…`, Outlook Web
client `9199bf20-…`:
- Bearer with `aud = https://outlook.office.com` present; scopes incl. `Mail.ReadWrite`, `Mail.Send`,
  `Calendars.ReadWrite(.All)`, `Contacts.ReadWrite`, `People.Read/ReadWrite`, `Tasks.ReadWrite`; ~24h.
- `GET /api/v2.0/me`, `/mailfolders/inbox/messages?$top=1`, `/calendarview` → all **200**; paging via
  `@odata.nextLink`; Israel-time `Prefer` honored. No Conditional Access block from the Mac context.
- The web client's **Graph** token does NOT carry Mail/Calendar scopes → REST v2.0 on
  `outlook.office.com` is the correct data plane, not Graph.
- **EC2 IP binding — RESOLVED (2026-11-30).** The Mac-captured state works from EC2's IP (mail +
  calendar GET all 200). No Conditional Access device/IP binding → hybrid confirmed, no VNC needed.
- **Live stack — VERIFIED (2026-11-30).** The real services end-to-end (store → token refresh → REST)
  returned the real mailbox (Alpir.Kritzler@pizzahut.com, unread + subjects) and calendar (24 events
  next 7d). Outlook path fully working.

**Slack — DONE (2026-11-30), partially blocked by Enterprise Grid.** Captured in the same SSO login
(`xoxc` token + `d` + `d-s` cookies). Live against Yum's Grid: `auth.test` ✅ and `search.messages` ✅,
but `conversations.list` and `users.conversations` return `enterprise_is_restricted` — the org blocks
channel/DM enumeration for **any** session token (Yum org policy, not a client choice). So within the
session approach the Slack surface is **search-first** (`search.messages` + reading specific
messages/threads, posting if allowed). `d-s` is required alongside `d` on Grid.

**Principle (reaffirmed by Alpir 2026-11-30): no official API integration anywhere** — not an Azure
app, not a Slack `xoxb` bot. Everything rides Alpir's own SSO session, captured once and **kept alive
continuously on EC2**. Keeping the session alive (the refresh cron) is a first-class deliverable.

## Architecture (hybrid, shared across providers)

1. **Unified login capture (one-time, Mac).** Headful Playwright login to Microsoft (MFA) → then open
   Slack (SSO auto-login) → capture both `storage_state`s → POST raw to EC2 `POST /api/connectors/
   import-state` over HTTPS (ngrok) → **EC2 encrypts (AES-256-GCM) and stores** per provider in the
   prod DB. (Fallback if CA IP-binds: capture on EC2 via temp VNC.)
2. **Feasibility from EC2 (read-only), per provider.** Confirm a `200` read with the stored state; if
   blocked → stop and alert in-app.
3. **Token manager + clients.** memory → encrypted store → fresh capture when near expiry; one silent
   refresh after a 401/invalid-auth.
   - MS REST v2.0: search mail (`$search`/`$filter`), read, send, reply/forward, `calendarview`
     (paged), create/update/cancel event, accept/decline invite, `findmeetingtimes`, people
     (`beta/me/people`).
   - Slack internal web API (acts as Alpir): list/read conversations & DMs, search, post message,
     reply in thread. Coexists with the existing **`xoxb` bot** sync (bot = org-wide message capture;
     user-session = act as Alpir).
4. **Assistant tools.** Read tools (mail/calendar/people; Slack DMs & channels). All write tools
   `prepare`/`confirm`, confirmed in-app.
5. **Continuity.** Calendar sync every 5 min (−14d…+90d) → snapshot for instant availability; merge
   with Google calendar without dupes (small-model name+date judgment, not time alone). Important-mail
   alerts (LLM filter) + morning-brief line: unread mail + invites awaiting reply (and, later, unread
   Slack DMs).

## Data model (both `schema.pg.ts` and `schema.ts` + bootstrap SQL in `database/src/index.ts`)

- `ssoConnections` — `id`, `provider` ('outlook'|'slack'), `label`, `encryptedState` (text),
  `tokenExpiresOn` (int), `realmId` (tenantId / Slack teamId), `scopes` (text), `lastRefreshAt` (int),
  `lastRefreshOk` (int 0/1), `lastError` (text), `createdAt`, `updatedAt`.
- `outlookCalendarSnapshot` — `id`, `eventId` (unique), `subject`, `start` (int), `end` (int),
  `isAllDay` (int), `location`, `organizer`, `responseStatus`, `webLink`, `raw` (json), `updatedAt`.
- `connectorWriteActions` — `id`, `provider`, `kind`, `payloadJson`, `summary`, `status`
  (pending|confirmed|done|failed|expired), `createdAt`, `expiresAt`, `confirmedAt`.
- Reuses existing Slack message model (`slackChannels/Members/Messages`, `personExternalIds`).

## tRPC API (all `protectedProcedure`, registered in `packages/api/src/index.ts`)

- `connectors` router: `importState` (raw → encrypt+store, per provider), `status` (health per
  provider), `confirmAction({actionId})`.
- `outlook` router: `searchMail`, `getMail`, `listCalendar`, `findFreeTime`, `findPerson`,
  `unreadAndInvites`; `prepareSendMail/Reply/Forward`, `prepareCreateEvent/UpdateEvent/CancelEvent`,
  `prepareRespondInvite`.
- `slack` router (user-session additions): `searchMessages`, `listDMs`, `readThread`;
  `prepareSend`, `prepareReply`.

## Cron (new routes + crontab lines, `CRON_SECRET` bearer)

- `POST /api/cron/connectors-refresh` — every 6h: headless Chromium reloads each provider's session
  with stored state, re-saves state, refreshes the token; on redirect to login → notify in-app. Built
  on `bank-chrome-launch` / `bank-browser-profile`.
- `POST /api/cron/outlook-calendar-sync` — every 5 min: `calendarview` −14d…+90d → snapshot, no dupes.

## UI surface

`/settings/connectors` (or extend `/settings`), Hebrew-first, RTL, `.btn`/`.input`/`.card`: per-
provider connection status, last refresh, scopes, "needs re-login" alert, "capture now" helper. A
**pending-writes inbox** in-app where each staged action shows its summary with Confirm / Discard.

## Testing (per phase)

Vitest: crypto round-trip; token-manager state machine (memory→store→recapture; one refresh after
401); MS REST client (mocked); Slack web client (mocked); prepare/confirm (reject same-turn confirm;
TTL expiry; confirm requires a post-prepare message); calendar snapshot dedupe. Playwright e2e for
`/settings/connectors` connect/status and the pending-writes confirm flow.

## Out of scope (for now)

- Replacing the existing `xoxb` Slack bot sync (it stays; user-session is additive).
- Shared-mailbox send-as; org-wide directory sync; non-work (personal) Microsoft/Slack accounts.

## Open questions (non-blocking for phases 1–2)

1. **CA IP/device binding from EC2** — decides hybrid vs VNC-on-EC2. First EC2 test.
2. **Refresh mechanism** — re-scrape the bearer via headless page load vs. capture the MSAL
   `refresh_token` for silent HTTP renewal (lighter on the 1GB box). Decide after inspecting the store.
3. **Slack sending** — once user-session send works, do we route Hugo's Slack sends through it (as
   Alpir) by default, leaving the bot for passive sync? Assumed yes unless told otherwise.
