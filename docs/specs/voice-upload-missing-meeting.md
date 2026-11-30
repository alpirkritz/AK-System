# Voice upload: tolerate a missing meeting

## Goal
A recording whose `meetingId` no longer exists must still be saved. Today the server answers "הפגישה לא נמצאה" (400) and the client keeps the recording on the device, so "שלח שוב" fails forever.

## Acceptance criteria
- `registerStoredVoiceFile` (single and resumable upload) saves the recording with `meetingId = null` when the meeting is missing, keeping the client's people and project.
- A warning is logged. Existing meetings behave as before.

## Data model / API / UI
None. No schema or tRPC shape change.

## Out of scope
Finding why the meeting disappeared (calendar re-sync, dropped auto-meeting).
