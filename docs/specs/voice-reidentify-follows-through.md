# Re-identifying a speaker updates action items and who owes whom

> **Slug:** `voice-reidentify-follows-through`  **Status:** Implemented  **Last Updated:** 2026-12-02

## Goal
After the owner changes who a speaker is and presses "שמור זיהוי", the summary, action items and commitments (מי חייב למי) are recomputed from the corrected identification.

## Gaps found
1. The previously named person stayed on the recording and the meeting, so the analysis and commitments could still land on them.
2. Only `proposed` commitments were replaced; an already-accepted commitment stayed on the wrong person.
3. The "nothing changed" check compared against the raw transcript, so taking a name back to "לא מזהה" never refreshed.

## Acceptance criteria
- [x] `voice_recording_people.added_by_speaker` (both schemas + SQLite bootstrap). Naming a speaker sets it for a new link.
- [x] Replacing speaker X's person A with B removes A from the recording and its meeting when no other speaker is A, the link has `added_by_speaker`, and A is not the owner. Anyone chosen before upload stays.
- [x] The refresh compares against the text the analysis was last written from.
- [x] After re-analysis, each accepted voice commitment is matched (token overlap ≥ 0.6) to the new item, keeps its status and task, and takes the new person/owner/wording; the duplicate proposal is dropped. Unmatched accepted rows are left as history.
- [x] A commitment that already has an action item (`task_id` set) is never changed — person, owner, wording and status stay. The new proposal is dropped only if it matches the same person.
- [x] Vitest `voice-reidentify.test.ts`.

## Out of scope
Commitments with an opened task are frozen by design. Recordings identified before this change have `added_by_speaker = false`, so their old links are never removed automatically.
