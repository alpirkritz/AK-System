# Spec — Notion Monitoring Listener (WhatsApp "monitoring")

> **Slug:** `notion-monitoring-listener`
> **Status:** Approved — implementing (agent id is `13`: `12` is taken by `12_linkedin_post_writer` on `main`)
> **Stack:** `next-trpc-monorepo`
> **Builds on:** `docs/specs/notion-release-notes-listener.md` (agent 11), same pattern, second source.

## Goal

A second deterministic listener agent. It watches the Notion database
`4311f239-0943-8196-9303-d985cbece822` (the link Alpir sent) and, for every **new record**, posts a
message (header "Monitoring Alert", Hebrew labels) with the record's details to the WhatsApp group **"monitoring"**
(JID `120363431105354746@g.us`). Exactly like agent 11: no LLM, announce-once, baseline on first run,
on/off switch in `/agents/manage`, draft mode until the WhatsApp channel is enabled.

## User stories

- As Alpir, when a record is added to the monitoring DB, the "monitoring" group gets it within ~5 min without me copying anything.
- As Alpir, a record is announced exactly once (no duplicates on re-polls, restarts, edits).
- As Alpir, I can switch the agent off, or leave WhatsApp delivery off (in-app only) until I trust it.
- As Alpir, the existing Releases agent keeps working exactly as before.

## Design

**Approach: generalize, don't copy.** `notion-release-notes.ts` already contains everything needed
(Notion query, block rendering, baseline/dedupe/retry, draft mode). Refactor it so the listener takes a
**source config** and register two sources, instead of duplicating ~400 lines:

```ts
interface ListenerSource {
  key: 'release_notes' | 'monitoring'
  agentId: string                 // '11_release_notes_listener' | '13_monitoring_listener'
  notificationTypeId: string      // 'notion_release_notes' | 'notion_monitoring'
  notionAccountLabel: 'DAZ'
  databaseId: () => string        // env override, default constant
  groupJid: () => string | undefined
  groupLabel: string              // 'טכני' | 'monitoring' (used in in-app notes)
  compose: (page, body) => string
  baselineMarkerId: string        // per source
}
```

- Release-notes source: behaviour, message text and tests unchanged (its marker stays `__baseline__`).
- Monitoring source: new `composeMonitoringMessage`.
- `createLiveReleaseNotesDeps()` / `runReleaseNotesListener()` keep their current exports (thin wrappers) so nothing that imports them breaks.

**Dedupe storage: reuse `notion_release_seen`.** Notion page ids are globally unique, so both sources can share the table. The only collision is the baseline marker row, hence the per-source `baselineMarkerId` (`__baseline__:monitoring` for the new one). **No schema change, no Postgres migration.**

**Flow per run** (identical to agent 11): query all pages → first run records them as `seen` without sending → afterwards every page not in the table (or `pending` with <5 attempts) is announced, oldest first → channel off = `drafted`, on = send to the group; failure = `pending`, retry, after 5 → `failed` and flagged in the agent's last-run status.

**Message composition (deterministic).** I could not read this database's schema from here, so the template is generic and drops nothing:

```
*<env icon> Monitoring Alert — <ENV> — <title>*
📅 <Date property if one exists, else created time>
• <each populated property>: <value>       (all types propertyText supports)
<page body rendered from blocks>
📄 <page url>
```

**Implementation note:** the Env mapping reuses `releaseEnv()` already on `main` (PROD 🔴, DEV 🟢, staging 🟡, other ⚪ with the raw value, empty → 🚨 header with no env tag); labels are upper-case (`PROD`/`DEV`). Runner generalization lives in `apps/web/src/lib/release-notes-runner.ts` (`runMonitoringAgent`) instead of a new file.

**Environment in the header.** The Notion property `Env` (select/status; matched by name, case-insensitive) decides the header: `Dev` → `🟢 Monitoring Alert — DEV — <title>`, `Prod` → `🔴 Monitoring Alert — PROD — <title>`. Match is case/whitespace-insensitive. If `Env` is missing, empty or any other value, the header falls back to `🚨 Monitoring Alert — <title>` (with the raw value shown as `— <value> —` when non-empty but unknown); the message is never dropped. `Env` is shown only in the header, not repeated in the property list.

Same 6000-char cap and WhatsApp-safe formatting (single-asterisk bold, no tables) as agent 11. Once I verify the real property names against a live record (read-only, with the DAZ token, during implementation) I'll order/label the important ones; unknown properties still render generically.

**Trigger.** New cron `GET|POST /api/cron/notion-monitoring` (CRON_SECRET bearer), every 5 min from `deploy/crontab.example`. Gated by the agent's switch (`isAgentEnabled('13_monitoring_listener')`); manual "run now" from the manage page uses `force`, as for agent 11.

**Agent surface.**
- `A_Agents/13_monitoring_listener.md` (card) + `S_Skills/wf_monitoring_listener.md`.
- `packages/api/src/agents-meta.ts`: add `13_monitoring_listener` to `CONTINUOUS_AGENT_IDS` (switch-only, no clock schedule).
- `apps/web/src/lib/agent-trigger-runner.ts`: route `13_monitoring_listener` to the new runner (as for agent 11).
- `apps/web/src/lib/release-notes-runner.ts`: generalized into one `notion-listener-runner.ts` (per-source agent id, notification type, group label in the "נשלח ל…" note); `release-notes-runner` re-exports for compatibility.

**Notification types — Dev/Prod routing configured in the UI (added 2026-12-09 at Alpir's request).** Two catalog types instead of one, so each environment is routed independently from `/settings/notifications` (existing UI, catalog-driven; no hardcoded routing, no schema change):

| type | Env | default |
|---|---|---|
| `notion_monitoring_prod` | `Prod`, staging, unknown or empty Env | WhatsApp on, in-app push on, Telegram off |
| `notion_monitoring_dev` | `Dev` | WhatsApp on, in-app push **off**, Telegram off |

Each has its own on/off and per-channel toggles. The listener resolves channels **per record** (`channels(page)`), picking the type from `Env`: WhatsApp off → `drafted` (in-app only), type off → the record is left untouched and announced once re-enabled. "Push off" suppresses the device/browser push; the alert still appears in the in-app notification list. Defaults are WhatsApp-on (unlike agent 11's draft default) because that is the stated intent for Dev; the agent itself stays off until switched on in `/agents/manage`.

**Config.**
- `MONITORING_NOTION_DB_ID` (optional override; default `4311f239094381969303d985cbece822`).
- `MONITORING_WHATSAPP_GROUP_JID=120363431105354746@g.us` — set on EC2 and added to the bridge's `WHATSAPP_ALLOWED_GROUP_JIDS`. Documented in `.env.example`.
- Notion account: **DAZ**, same as agent 11. The DAZ integration must have this database shared with it (Notion "Connections"), otherwise the query returns 404.

## Data model changes

None. (`schema.pg.ts` / `schema.ts` untouched; `notion_release_seen` reused with a per-source baseline marker.)

## tRPC API

No new procedures. Agent appears in existing `agents.*` listing/`setSchedule` via the card + `CONTINUOUS_AGENT_IDS`.

## UI surface

Fix (found while verifying): the "הרצה לפי שעה" / schedule section of `AgentConfigPanel` was squeezed to a sliver on `/agents/manage` → "הגדרות והרצה" because the panel was a `flex-1 overflow-y-auto` child of an already-scrolling flex column next to the rules panel; it now uses `shrink-0` and no own scroll. Otherwise none new. The card shows up in `/agents/manage` automatically (discovered at request time); the notification type shows in `/settings/notifications`. No UI-designer step.

## Acceptance criteria

- [ ] A new page in the monitoring DB produces exactly one message to the "monitoring" group within ~5 min (WhatsApp channel on), or a single in-app draft (channel off).
- [ ] Re-runs/restarts never re-send; edits to existing records never trigger a send.
- [ ] First run after enabling only baselines existing records — and does so independently of agent 11's baseline.
- [ ] Switch off = no Notion query, no send. Manual run works while off.
- [ ] Bridge failure → `pending`, retried, `failed` after 5 attempts and shown as `error` on the manage page.
- [ ] Dev and Prod are routed by independent notification types visible in `/settings/notifications`; with defaults, a Dev alert reaches WhatsApp without a push and a Prod alert reaches WhatsApp and push; changing the toggles changes that without a deploy.
- [ ] Header shows 🟢 Dev / 🔴 Prod per the `Env` property; missing/unknown `Env` still sends with the neutral 🚨 header.
- [ ] Message contains title, every populated property, and full body; Hebrew; WhatsApp-safe.
- [ ] Agent 11 behaviour and its existing tests are unchanged and still green.
- [ ] Vitest: monitoring baseline isolation from release-notes, announce-once, draft mode, retry/max-attempts, compose generic properties (Notion + bridge mocked). No Playwright (no new user-facing flow).

## Out of scope

Re-announcing edits or status changes; any LLM summarization; other groups; writing to Notion; Notion webhooks; a monitoring dashboard in the app.

## Open questions

1. ~~DAZ access to this DB~~ — verified 2026-12-09: DAZ reads it (title "Ops Alerts"; properties Name, Date, Services, Schema changes (checkbox), Env (select Prod/Dev); 2 existing records).
2. **Message styling** — header is "Monitoring Alert" + Env icon (🟢 Dev / 🔴 Prod), confirmed by Alpir; each record is an alert. Open only: whether a specific property (e.g. severity) should be surfaced at the top once I see the real schema.
3. **Draft first?** Default is draft mode (WhatsApp channel off) like agent 11; you flip it on in Settings once the in-app drafts look right.
