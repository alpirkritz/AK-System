# Monitoring WhatsApp message format

Status: approved by Alpir 2026-12-10 (mockup in chat). Follow-up to `notion-monitoring-listener.md`.

## Goal
The monitoring alert that lands in the WhatsApp group is hard to read: every line mixes Hebrew labels with English values (emails, ids, `<—>`), so bullets jump sides and order breaks, and everything is one flat list. Make it scannable.

## User stories
- As Alpir I see the severity/env, what happened and the key number at a glance.
- As Alpir I see where (plot), who (user, org) and what (run type, last stage) in separate groups.
- Empty fields (`משתמש: — <—>`) don't clutter the message; nothing populated is ever dropped.

## Acceptance criteria
- Header: `*🔴 התראת Monitoring · PROD*` (🟢 DEV, 🟡 staging, ⚪ other, `🚨 התראת Monitoring` when Env is empty).
- Summary line `⚠️ *<heading>*` — the body's first `*heading*`, else the page title; for stuck runs it carries `— N שניות (כ-M דק׳) בלי התקדמות`. Page title is kept as a `🔖` line unless the body is structured (>=2 known fields) and the title is derived from it.
- Date line `📅 dd/mm/yyyy`.
- Groups separated by a blank line, each line starts with an emoji + bold Hebrew label (RTL-safe): where (`📍 מגרש`), who (`👤 משתמש` — name and/or user id, `🏢 ארגון`), what (`🧩 שירות`, `⚙️ ריצה`, `🔹 שלב אחרון`, `💬 הודעה`), `🔎 trace`.
- Empty values (`—`, `<—>`, blank) omitted. Duplicate halves (`a · a`) collapsed.
- Unknown properties / body fields render as `▫️ *key:* value`; free-text body lines kept as-is. Nothing populated is dropped.
- Link `📄 <notion url>` last; 6000-char cap unchanged. WhatsApp-safe markup only.

## Data model / API / UI
None. Only `composeMonitoringMessage` in `packages/api/src/services/notion-release-notes.ts` (+ tests). Release-notes format untouched.

## Out of scope
Changing how DAZ writes the Notion page; Telegram/in-app formatting.
