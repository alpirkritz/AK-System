# Privacy policy covers every Google scope the app requests

> **Slug:** `privacy-policy-google-scopes`
> **Status:** Approved by the owner in chat (2026-12-06)

## Goal

The Google OAuth consent screen is being switched from *Testing* to *In production* so refresh
tokens stop expiring every 7 days. The public `/privacy` page only describes the Drive backup
(`drive.file`), but the app also requests Gmail, Calendar and Contacts scopes. The policy must
describe each scope truthfully before it is given to Google.

## Acceptance criteria

- `/privacy` (still public, no session) lists every scope in `packages/api/src/google-calendar-auth.ts`
  plus `drive.file`, with what the app does with it and what it never does.
- It contains the Google API Services User Data Policy "Limited Use" statement.
- It states data is stored on the operator's own server and says honestly that content may be sent to an
  AI model (Google Gemini API) to produce results for the owner.
- `/about` mentions the calendar, email and contacts features and links to `/privacy`.
- Hebrew first, English paragraph included. No other route becomes public.

## Facts the copy relies on (verified in code)

| Scope | Real use |
|---|---|
| `calendar.readonly` | Sync events (`services/google-calendar.ts`). |
| `calendar.events` | Decline an invitation on the owner's behalf (`declineGoogleEvent`) and keep the app's own copies of events in a dedicated calendar. |
| `gmail.readonly` | Search/read messages to link email with people, meetings and commitments, and to import broker statements (`services/gmail.ts`, `services/email-sync.ts`). Never sends, modifies or deletes mail. |
| `contacts.readonly` | Read the owner's own contacts to fill phone, company and job title on people (`services/google-contacts-sync.ts`, `google-phone-fill.ts`, `google-profile-fill.ts`). |
| `userinfo.email` | Identify which Google account is connected. |
| `drive.file` | Encrypted backups, files the app created itself. |

## Out of scope

No data model, tRPC or behavior change. No new public routes.
