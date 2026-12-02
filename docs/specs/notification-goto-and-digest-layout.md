# Notification "go to target" + tidy Slack digest

## Goal
1. "עבור ליעד" must open the relevant screen, never fall back to the dashboard.
2. The daily Slack summary (and any digest) reads as structured sections on WhatsApp and in the app.

## Acceptance criteria
- Mobile: `/commitments`, `/waiting`, `/relationships`, `/voice`, `/agents?agent=<id>` map to their screens; unknown URLs hide the button instead of opening `/`.
- Digests: title, blank line, per-source bold label, `• ` bullets one per line; run-on single-paragraph output is split before each emoji item.
- App popup renders `*label*` lines as section labels and `•` lines as bullets (web + mobile).

## Data model / tRPC
None.

## UI surface
`apps/mobile/lib/api.ts`, `apps/mobile/app/(tabs)/notifications.tsx`, `apps/*/lib/notification-format.ts`, `apps/web/src/lib/digest-layout.ts`, Hugo prompt in `gemini-agent-engine.ts`.

## Out of scope
Editing the user's stored scheduled trigger message for the Slack summary.
