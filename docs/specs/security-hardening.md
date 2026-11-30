# Security Hardening — close what is open, and fail closed

> **Slug:** `security-hardening`
> **Status:** Draft v1 — awaiting owner approval
> **Last Updated:** 2026-11-30
> **Baseline:** `origin/main` @ `cc99b81` (release 18)
> **Origin:** the security review of 2026-11-30, re-verified against the code on the same day. Split out of `harness-hardening` ("Out of Scope").

## Goal

The app is reachable from the internet through a static ngrok domain. Today it is protected mostly by configuration that happens to be set: an email allow-list, a cron secret, a security group that opens only port 22. Each of those, if unset or changed, opens the app without any error. This spec closes the routes that are open today regardless of configuration, and makes every configuration-dependent control fail closed, so a missing variable stops the app from starting instead of silently removing a lock.

It changes no feature. A correctly configured production keeps working exactly as it does now.

## What was verified (2026-11-30)

| # | Finding | Evidence | Reachable today |
|---|---|---|---|
| 1 | `/api/analyze` has no authentication | `apps/web/src/app/api/analyze/route.ts`: reads `GEMINI_API_KEY` and forwards any text or image to Gemini. The middleware lets every `/api` path through. | Yes. Anyone with the URL can spend the owner's Gemini quota. |
| 2 | Slack OAuth start and callback have no session and no state check | `api/slack/oauth/route.ts` generates `state` and never stores it. `api/slack/oauth/callback/route.ts` exchanges any `code` and calls `upsertConnection`. | Yes. A visitor can replace the Slack connection with a workspace they control. |
| 3 | Google Calendar OAuth callback trusts an unsigned state | `packages/api/src/google-calendar-auth.ts`: state is base64 JSON `{ userId, returnTo }`; `parse…` falls back to `userId: 'default'`. The callback has no session check and calls `upsertGoogleCalendarConnection`. | Yes. A visitor can attach a Google account of their own as the owner's calendar connection. |
| 4 | The cron secret fails open | 28 files read `CRON_SECRET` with `if (secret) { …check… }` or `if (!secret) return true` (`lib/harness-push.ts`, `lib/scheduled-agents-runner.ts`, every `api/cron/*` route). | Not today (the secret is set in production). One missing variable opens every cron endpoint, including the ones that send messages and run agents. |
| 5 | The email allow-list fails open | `apps/web/src/lib/auth.ts`: `if (allowedEmails.length === 0) return true`. Same pattern in `lib/mobile-auth.ts`. | Not today (two addresses are set). An empty variable lets any Google account in. |
| 6 | `SKIP_AUTH_IN_PRODUCTION=1` removes authentication everywhere | `middleware.ts`, `api/trpc/[trpc]/route.ts`, `lib/api-session.ts`. | Not today (unset). It is one environment variable away, with no warning. |
| 7 | The Telegram webhook does not verify the sender | `api/telegram/webhook/route.ts` has no secret-token check. `lib/telegram-bot.ts` acts only on `TELEGRAM_ALLOWED_CHAT_ID`, but the chat id is in the request body, which anyone can write. | Yes, for anyone who knows or guesses the chat id: they can send text to Hugo as the owner. |
| 8 | The WhatsApp bridge shows its pairing QR and status without authentication | `apps/whatsapp-bridge/src/server.ts`: `/`, `/qr`, `/status`, `/health` have no `requireAuth`. | Not from outside today: port 3001 is closed by the security group (checked from the owner's Mac). Reachable from the host and from anything that can reach the Docker network. |
| 9 | Ports 3000 and 3001 are published on every interface | `deploy/docker-compose*.yml`: `'3000:3000'`, `'3001:3001'`. | Not from outside today (same check). The only thing between them and the internet is a security-group rule nobody tests. |
| 10 | Hugo changes its own standing instructions and memory without confirmation | `apps/web/src/lib/conversation-engine.ts`: `update_instruction` writes `memory.instructions` (with `mode: 'replace'` it overwrites them); `remember` writes a memory. Both run on any inbound message that reaches Hugo. | Yes, through any channel that reaches Hugo — including finding 7, and text Hugo reads from mail, WhatsApp groups or web pages. |
| 11 | No rate limit anywhere | No rate-limit code in `apps/web/src` or `packages/api/src`. | Yes. Matters most for 1, 7 and the login and mobile-token routes. |

Checked and found sound: every tRPC procedure is `protectedProcedure`; the voice, push, chat, agents, WhatsApp-ingest and work-comms routes resolve a session or a shared secret and refuse without one (`work-comms-auth.ts` and `whatsapp-bot.ts` already fail closed); `/api/slack/events` verifies Slack's signature; `/api/auth/mobile/dev` exists only in development; `/api/health` and `/api/version` expose nothing sensitive; production secrets are long.

Not checked: the AWS security group from a second network, the ngrok account's own settings, the contents of the backups, dependency advisories.

## Design principles

1. **Fail closed.** A control that depends on configuration refuses when the configuration is missing. Production refuses to start without it.
2. **One helper per kind of caller.** Session, cron secret, bridge secret, webhook signature: each is checked by one function that every route uses, so a new route cannot forget it without a test failing.
3. **A default-deny test.** A test lists every `route.ts` and fails when one is not on an explicit list with its guard.
4. **The agent does not rewrite its own rules from text it read.**
5. **Nothing here needs the owner to do anything on a working day** — only on a misconfigured one.

## User Stories

- As the owner, I want nobody without my session to use my Gemini key, my Slack connection or my calendar connection.
- As the owner, I want a missing secret to stop the deploy, not to open the app.
- As the owner, I want Hugo to ask me before it changes what it will do in every future conversation.
- As the owner, I want a message that claims to come from Telegram to be from Telegram.
- As a developer, I want adding an API route without a guard to fail the tests.

## Acceptance Criteria

### A. Routes that are open today

- [ ] `/api/analyze` is deleted. No code in `apps/web` or `apps/mobile` calls it (checked 2026-11-30). If the owner names a caller (open question 1), it is kept behind `resolveRequestSession` and returns 401 without a session.
- [ ] `/api/slack/oauth` requires a session. It stores `state` in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie that expires in 10 minutes.
- [ ] `/api/slack/oauth/callback` requires a session, compares the `state` parameter to the cookie with a constant-time comparison, clears the cookie, and refuses on mismatch with a redirect to `/settings/slack?error=state_mismatch`. No token exchange happens before both checks pass.
- [ ] Google Calendar OAuth `state` is signed: `base64url(payload) + '.' + HMAC-SHA256(payload, NEXTAUTH_SECRET)`, with `payload = { userId, returnTo, nonce, exp }` and `exp` 10 minutes ahead. `parseGoogleCalendarOAuthState` returns `null` for a missing, malformed, expired or wrongly signed state — never a default user.
- [ ] `/api/auth/google-calendar/callback` refuses a `null` state. For `returnTo: 'web'` it also requires a session whose user id equals the state's `userId`. For `returnTo: 'mobile'` (no cookie in the system browser) the signed state is the proof. The mobile app already gets its Google URL from the server through the authenticated procedure `calendar.startGoogleOAuth` (`apps/mobile/lib/data.ts`), so the server signs the state there and no mobile change or new build is needed.
- [ ] `/api/telegram/webhook` requires the header `X-Telegram-Bot-Api-Secret-Token` to equal `TELEGRAM_WEBHOOK_SECRET` (constant-time). Without the variable the route answers 503 and processes nothing. `scripts` gain one command that registers the webhook with that secret, and `docs/deploy` says to run it once.

### B. Fail closed

- [ ] One function, `requireCronSecret(request)` in `apps/web/src/lib/cron-auth.ts`, replaces every inline `CRON_SECRET` check (28 files). It returns 401 on a wrong or missing token, and **503 when `CRON_SECRET` is not set and `NODE_ENV` is `production`**. In development and under test an unset secret still allows the call, so local cron scripts keep working.
- [ ] `cronAuthorized` in `lib/harness-push.ts` is removed in favour of it.
- [ ] `ALLOWED_EMAILS`: in production an empty list rejects every sign-in (web and mobile). In development an empty list keeps allowing any account.
- [ ] `SKIP_AUTH_IN_PRODUCTION` is honoured only when `NODE_ENV !== 'production'` **or** `ALLOW_INSECURE_NO_AUTH=1` is also set; when it is in effect in production, every response carries the header `X-AK-Auth: disabled` and the server logs one error line per start. (It exists as an escape hatch for a locked-out owner; it stays, but it can no longer be switched on by one stray variable.)
- [ ] `apps/web/src/lib/startup-checks.ts` runs once at server start in production and throws — the container does not come up — when any of these is missing or shorter than 32 characters: `NEXTAUTH_SECRET`, `CRON_SECRET`; or missing: `ALLOWED_EMAILS`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`; and, when the matching feature is configured: `WHATSAPP_BRIDGE_SECRET`, `TELEGRAM_WEBHOOK_SECRET`, `SLACK_SIGNING_SECRET`. The error names the variable and never prints a value.
- [ ] `scripts/deploy-ec2.sh` runs the same check against `deploy/production.env` before it syncs anything, so a bad file stops the deploy on the Mac.

### C. Network exposure

- [ ] `deploy/docker-compose*.yml` publish `127.0.0.1:3000:3000` and `127.0.0.1:3001:3001`. ngrok runs on the host and keeps working; the health check in `deploy-ec2.sh` already uses `127.0.0.1`.
- [ ] The web container reaches the bridge over the compose network (`http://whatsapp-bridge:3001`, as `deploy/production.env.example` already suggests), not through the host port; the implementer confirms the production value before the port binding changes.
- [ ] The bridge's `/`, `/qr` and `/status` require the bridge secret (`Authorization: Bearer` or a `?token=` query for the QR page opened in a browser). `/health` stays open and returns only `{ ok: true }`.
- [ ] `scripts/ec2-whatsapp-pair.sh` already opens the QR page through an SSH tunnel to `127.0.0.1:3001`; it keeps working with the loopback binding and now adds the token to the URL it opens.
- [ ] `docs/deploy/ec2-production.md` states that the security group must allow inbound 22 only, and gives the one `aws` command that lists its rules.

### D. The agent's own rules

- [ ] `update_instruction` and `remember` no longer write directly. They create a **pending change** and reply with what was proposed. The change is applied when the owner confirms: by tapping "אשר" on the notification, in `/memory`, or by answering "אשר" to the proposal in the same chat within 10 minutes.
- [ ] A pending change stores: tool, the full new content, the previous content (for `replace`), the channel and the message that triggered it, created-at. It expires after 7 days.
- [ ] `update_instruction` with `mode: 'replace'` always requires confirmation in the app, never by chat reply.
- [ ] A change requested while Hugo is processing content it did not get from the owner directly (a mail body, a WhatsApp group message, a fetched page, a meeting transcript) is always pending and its proposal says where the text came from.
- [ ] `/memory` lists pending changes with approve and discard, and the last 20 applied changes with "undo" for instruction changes (restores the previous content).
- [ ] Existing instructions and memories are untouched.

### E. Rate limits

- [ ] A small in-memory limiter (per process; production runs one) keyed by route and client IP (`X-Forwarded-For` as set by ngrok, falling back to the socket address):

| Route | Limit |
|---|---|
| `/api/auth/*` sign-in and `/api/auth/mobile/google` | 10 per minute per IP |
| `/api/telegram/webhook`, `/api/whatsapp/webhook`, `/api/slack/events` | 120 per minute per IP |
| `/api/analyze` (if kept) | 20 per hour per session |
| every other `/api/*` without a session | 60 per minute per IP |

- [ ] Over the limit the route answers 429 with `Retry-After`. Authenticated tRPC calls are not limited.

### F. Tests

- [ ] **Route inventory test:** enumerates every `apps/web/src/app/api/**/route.ts` and fails unless each path is in a table that names its guard (`session`, `cron`, `bridge`, `signature`, `public`). The `public` list is exactly: `auth/[...nextauth]`, `health`, `version`.
- [ ] For each guard kind, one test calls a real route without credentials and expects 401 (or 503 for an unset secret in production mode).
- [ ] OAuth: a callback with no state, a tampered state, an expired state and a state for another user each refuse without calling the token exchange.
- [ ] Startup check: each required variable missing or short throws with its name; a complete set passes; no value appears in the message.
- [ ] Fail-closed: `NODE_ENV=production` with no `CRON_SECRET` → 503; with no `ALLOWED_EMAILS` → sign-in refused; `SKIP_AUTH_IN_PRODUCTION=1` alone → still authenticated.
- [ ] Agent: `update_instruction` and `remember` leave instructions and memories unchanged until confirmed; `replace` cannot be confirmed by chat; a change proposed from mail content is marked with its source.
- [ ] Bridge: `/qr` and `/status` without the secret → 401.
- [ ] Playwright: a pending instruction change appears in `/memory`, approve applies it, undo restores the previous text.

## Data Model

Apply to `schema.pg.ts`, `schema.ts` and the SQLite bootstrap in `packages/database/src/index.ts`.

### `agent_pending_changes` — new table

| column | type | notes |
|---|---|---|
| `id` | text PK | |
| `tool` | text, not null | `update_instruction` \| `remember` |
| `mode` | text | `append` \| `replace` (instructions only) |
| `content` | text, not null | what would be written |
| `previous_content` | text | instructions before the change |
| `origin_channel` | text | `chat` \| `whatsapp` \| `telegram` \| `agent_run` |
| `origin_source` | text | `owner` \| `email` \| `whatsapp_group` \| `web` \| `transcript` |
| `origin_ref` | text | message or run id |
| `status` | text, not null, default `'pending'` | `pending` \| `applied` \| `discarded` \| `expired` \| `undone` |
| `created_at`, `resolved_at` | text | |

Index on `(status, created_at)`.

No other schema change.

## tRPC API

All `protectedProcedure`, router `memory`.

| Procedure | Type | Input | Returns |
|---|---|---|---|
| `pendingChanges.list` | query | — | pending, plus the last 20 resolved |
| `pendingChanges.approve` | mutation | `{ id }` | applies and marks `applied` |
| `pendingChanges.discard` | mutation | `{ id }` | marks `discarded` |
| `pendingChanges.undo` | mutation | `{ id }` | instruction changes only; restores `previous_content` |

Router `calendar`: `startGoogleOAuth` keeps its signature; the state inside the URL it returns is now signed.

## Service changes

| File | Change |
|---|---|
| `apps/web/src/lib/cron-auth.ts` (new) | `requireCronSecret` |
| `apps/web/src/lib/startup-checks.ts` (new), `apps/web/src/instrumentation.ts` (new) | required configuration, run at start |
| `apps/web/src/lib/rate-limit.ts` (new) | limiter |
| `apps/web/src/lib/auth.ts`, `mobile-auth.ts`, `middleware.ts`, `api-session.ts`, `api/trpc/[trpc]/route.ts` | allow-list and skip-auth rules |
| `apps/web/src/app/api/analyze/route.ts` | session, or removal |
| `apps/web/src/app/api/slack/oauth/*` | session and state |
| `packages/api/src/google-calendar-auth.ts`, `api/auth/google-calendar/*`, `routers/calendar.ts` (`startGoogleOAuth`) | signed state, issued by the server |
| `apps/web/src/app/api/telegram/webhook/route.ts`, `scripts/telegram-set-webhook.sh` (new) | secret token |
| every `apps/web/src/app/api/cron/*/route.ts`, `lib/scheduled-agents-runner.ts`, `lib/harness-push.ts` | `requireCronSecret` |
| `apps/web/src/lib/conversation-engine.ts`, `packages/api/src/services/agent-pending-changes.ts` (new) | pending changes |
| `apps/whatsapp-bridge/src/server.ts` | auth on `/`, `/qr`, `/status` |
| `deploy/docker-compose*.yml`, `deploy/production.env.example`, `scripts/deploy-ec2.sh`, `scripts/ec2-whatsapp-pair.sh`, `docs/deploy/*.md` | bindings, checks, docs |

## UI Surface

Requires the UI Designer pass.

- `apps/web/src/app/memory/page.tsx` — a "שינויים שממתינים לאישור" block (content, where it came from, אשר / בטל) and "שינויים אחרונים" with "בטל שינוי".
- A notification type `agent_pending_change` with an approve action; listed in `/settings/notifications`.
- `apps/mobile` — the notification opens `/memory`. No new screen and no new build.

## Rollout

1. **Close what is open** — A, C. No owner action except running the Telegram webhook command once. Deploy.
2. **Fail closed** — B, F. Before deploy: run the startup check against `deploy/production.env` and fix what it reports.
3. **The agent's rules** — D, then E.

Each phase is deployable on its own.

## Out of Scope

- Multi-user access, roles, or sharing.
- Encrypting the SQLite file at rest; rotating existing secrets; a secrets manager.
- A web application firewall, or moving off ngrok.
- Prompt-injection defences beyond section D (output filtering, tool allow-lists per channel).
- Dependency and container-image scanning.
- An audit log of every agent tool call (`agent_run_logs` already records runs).

## Open Questions

1. **`/api/analyze`** — nothing in the repository calls it. Is it used from outside (a phone shortcut, a script)? If not, it is deleted.
2. **`SKIP_AUTH_IN_PRODUCTION`** — keep it behind the second variable as specified, or remove it entirely?
3. **Confirming by chat** — is "אשר" in the same chat within 10 minutes acceptable for `remember` and for appended instructions, or should every change be confirmed in the app?
4. **Telegram** — is the bot still in use? If not, the webhook route can be removed instead of secured.
