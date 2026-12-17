# Recording Inside the Meeting Page

> **Slug:** `recording-inside-meeting-page`
> **Status:** Draft — awaiting approval
> **Last Updated:** 2026-12-17

## Goal

While recording a calendar meeting, the user sees the **full meeting page** (prep / talking points,
attendees, analysis, Notion summaries, notes) with the **recording controls embedded in it** — instead of
being sent to `/voice`, which shows only the recorder and a small, height-capped prep box
(`RecordingAside`, `max-h-48`).

## Problem today

`🎙 הקלט פגישה` on `/meetings/[id]` navigates to `/voice?meeting=<id>`. During recording the voice page
renders just the timer/controls plus a 192px-tall prep excerpt and a notes textarea. The user cannot see
the meeting's talking points, attendees or earlier context while the conversation is happening.

## User Stories

- As a user in a meeting, I want the meeting page to stay on screen while I record, so I can follow the
  talking points and attendees.
- As a user, I want to pause / resume / stop the recording and jot follow-up notes without leaving the page.
- As a user, I want reloading or navigating away mid-recording to behave exactly as it does today
  (local backup, resume) — no regression in "recording never lost".

## Acceptance Criteria

- [ ] On `/meetings/[id]`, pressing `🎙 הקלט פגישה` starts the consent/start flow **in place** (no route
      change to `/voice`).
- [ ] While `recorder.state` is `recording` or `paused`, the page shows a sticky **recording bar** at the
      top of the content: red pulse dot, timer, level meter, השהה/המשך, עצור ושלח, and the follow-up notes
      textarea (collapsible). The rest of the page (prep at full height, attendees, analysis, Notion
      summaries) renders unchanged and fully scrollable beneath it.
- [ ] Prep in this mode is **not** height-capped (uses the page's normal prep card).
- [ ] The "no call audio signal" warning, notes-save error, wake-lock note and local-backup-failed
      banner appear in the bar exactly as on `/voice`.
- [ ] Stop → the existing review step (people/project confirm, `העלה שיחה`, ביטול) appears in the same
      page (as a panel/modal over it), then upload progress, then the existing result/speaker flow
      continues to work (links to `/voice?recording=<id>` remain valid).
- [ ] `/voice` (free recording, import, recording results, saved-recordings recovery) keeps working.
      `/voice?meeting=<id>` redirects to `/meetings/<id>?record=1`.
- [ ] `/meetings/[id]?record=1` opens the consent step automatically (no auto-start of the mic without
      the user's consent click).
- [ ] RTL, dark theme and `.btn`/`.card`/`.input` classes respected; on phones the bar stays compact
      (timer + 2 buttons; notes behind a toggle).
- [ ] Recorder logic is **shared**, not duplicated: the recording state/handlers currently inside
      `VoicePageInner` move to a reusable hook/component used by both `/voice` and the meeting page.

## Data Model Changes

None (`schema.pg.ts` and `schema.ts` unchanged).

## tRPC API

No new procedures. Reuses `meetings.getPrep`, the existing upload route/resumable upload, capture-notes
persistence and `startContext` for `meetingId`/`meetingTitle`/people/project.

## UI Surface

- `apps/web/src/app/voice/` — extract from `VoicePageInner` into e.g. `voice/components/` +
  `voice/lib/use-voice-capture.ts`: recorder wiring, local backup queue, notes autosave, consent, start,
  `stopAndReview`, upload, review panel, `RecordingBar`.
- `apps/web/src/app/meetings/[id]/page.tsx` — action bar button starts recording in place; render
  `RecordingBar` (sticky) and review/upload panel; honour `?record=1`.
- `apps/web/src/app/voice/page.tsx` — consume the shared hook; redirect `?meeting=` to the meeting page.
- UI Designer review required (sticky bar, RTL, mobile).

## Out of Scope

- Mobile app (Expo) recording UI.
- Free recordings without a meeting (stay on `/voice`).
- Changing transcription/analysis pipeline or the review step's content.
- Recording from the meetings list rows (they will just link to the meeting page flow).

## Tests

- Vitest: any extracted pure helpers (clock/format, redirect param mapping).
- Playwright: from a meeting page start recording (fake media stream), verify prep stays visible and
  untruncated, bar shows timer, pause/resume, stop → review panel → upload; `/voice?meeting=x`
  redirects. Update existing voice e2e that assume the `/voice?meeting=` route.

## Open Questions

1. Should navigating to another page mid-recording be blocked/confirmed? (Proposed: `beforeunload`
   warning, same as today; in-app links show a confirm.)
2. Bar position: sticky top (proposed) vs. floating bottom on mobile.
3. Should the notes textarea stay in the bar or become a second card next to prep?
