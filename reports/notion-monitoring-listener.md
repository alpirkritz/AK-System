# Report — notion-monitoring-listener

**Verdict: APPROVED WITH NITS** (self-review; not independently reviewed)

Branch `feat/notion-monitoring-listener` (worktree `AK-System-monitoring`, from `main` @ 6d64b29). Not committed or deployed.

## What changed
- `notion-release-notes.ts` generalized to a per-source listener (compose, baseline marker, channels per page). Agent 11 behaviour unchanged.
- New agent `13_monitoring_listener` (`12` is taken by `12_linkedin_post_writer`): Notion "Ops Alerts" → WhatsApp "monitoring". Cron `/api/cron/notion-monitoring`, card, skill, `.env.example`, `deploy/crontab.example`.
- Header `🔴 Monitoring Alert — PROD — <name>` / `🟢 … DEV …` from the `Env` column (neutral 🚨 when empty).
- Dev/Prod routing is configurable in `/settings/notifications`: two notification types (`notion_monitoring_prod`, `notion_monitoring_dev`), each with its own enabled/WhatsApp/push/Telegram toggles; chosen per record from `Env`. Defaults: Prod = WhatsApp + push; Dev = WhatsApp only.
- UI fix: the schedule section ("הרצה לפי שעה") on `/agents/manage` was squeezed by the rules panel (`flex-1 overflow-y-auto` child of an already-scrolling flex column); `AgentConfigPanel` root is now `shrink-0`.
- No schema change.

## Checks
- `notion-release-notes.test.ts`: 19/19 (incl. 10 new: Env header, neutral fallback, per-source baseline isolation, announce-once, draft/retry/failed, per-Env channel routing, type switched off).
- Full `packages/api` vitest: 2059 pass, 1 fail (`harness-reasoner.test.ts` › `spend_spike_vs_meetings`) — **fails identically on `main` (AK-System-clean)**, unrelated.
- `pnpm -r run lint`: no new warnings. `pnpm --filter @ak-system/web build`: succeeds.
- Live Notion read (DAZ token, read-only): DB "Ops Alerts" readable, properties Name/Date/Services/Schema changes/Env, 2 existing records.
- Browser (next dev on the worktree): Hugo's config panel now renders at full height (1013px, content = height) with the rules panel starting right below; agent 13 listed with the "האזנה אוטומטית" toggle; both Monitoring Alert types listed in `/settings/notifications`.

## Not verified
- No live WhatsApp send and no live in-app push (needs `MONITORING_WHATSAPP_GROUP_JID` on EC2 + the JID in the bridge's `WHATSAPP_ALLOWED_GROUP_JIDS`, then enabling the agent).
- The squeezed-schedule bug was confirmed fixed on the worktree layout; I could not reproduce the "before" state on the user's exact build.
- Dev "push off" suppresses the device/browser push only; the alert still appears in the in-app notifications list (to hide it fully, switch the Dev type off, which also stops WhatsApp).
- No Playwright (no new flow).

## Nits / follow-ups
- Staging/unknown Env alerts use the Prod settings.
- WhatsApp group JID is a server env var (as for agent 11), not a UI setting.
- Deploy: ship from `AK-System-clean` after merge; add the env var + crontab line on EC2.
