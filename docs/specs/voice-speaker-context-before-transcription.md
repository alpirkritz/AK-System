# Voice: context and speaker count before transcription

> **Slug:** `voice-speaker-context-before-transcription`  **Status:** Draft — awaiting approval  **Last Updated:** 2026-12-03

## Goal
A recording of a room with several people (e.g. five) comes out of transcription with several speakers, not one or two, and the summary stops treating everyone as "the same speaker".

## Cause (verified in code)
- `TRANSCRIBE_PROMPT` (`packages/api/src/services/voice.ts`) gives Gemini only the owner's identity. No participant count, names, roles, project or world. Gemini therefore merges similar voices into one "דובר N".
- Hugo's context (org chart, known people) reaches the model only at the *analysis* step, after transcription, when labels are already merged.
- Speaker naming afterwards is text-only (`attributeSpeakersFromCandidates`), so it cannot split merged labels.
- The analysis prompt says "do not hard-assign speaker labels" but never says that distinct labels are distinct people or how to treat uncertainty.

## Scope (fast track: A + B + E)
**A. Context before Gemini.** Before transcribing, build a short context block and add it to the transcription prompt:
- people on the recording (`voice_recording_people` / confirmed attendees; calendar invitees when context is not confirmed): name, role, company;
- org-chart lines for them via `orgLinesForPeople` / `buildOrgContext` (world = recording's project/workspace when known);
- meeting title and project name when known.
The block is best-effort: any failure yields an empty block and transcription proceeds as today.

**B. Expected speaker count.** `expectedSpeakers = max(1, chosen people + owner if not among them)`, or a user-entered number when given. The count is a **floor, never a cap**. The prompt states: "At least N people are expected in this recording, but there may be more (people who were not listed, or who joined late). Do not merge different voices into one label; when unsure, prefer a separate label. Any voice that does not match the listed people gets its own new label." The model is never told to stop at N or to force voices into N labels. No hint is added when the count is unknown. For chunked long recordings every chunk gets the same hint and context.

**E. Summary wording.** The analysis prompt states that distinct `דובר N` labels are different people, forbids "same speaker" phrasing, and asks to say "לא ודאי" instead of merging when attribution is unclear.

## Acceptance criteria
- [ ] `transcribeWithGemini` accepts an optional context (`{ expectedSpeakers?, participants?, orgBlock?, meetingTitle?, projectName? }`) and renders it into the prompt; no context → prompt identical to today.
- [ ] `processRecording` builds the context from DB before transcribing (single and chunked paths); context failure never fails the recording.
- [ ] Prompt contains the speaker-count instruction only when a count is known.
- [ ] Org context respects world scoping (no Dragontail facts in other worlds), reusing `buildOrgContext`.
- [ ] Analysis prompt contains the distinct-labels and uncertainty rules.
- [ ] Vitest: prompt rendering with/without context; context builder with chosen people, with none, and with a throwing org loader; analysis prompt text.
- [ ] The count is phrased as a minimum ("at least N… may be more"); a test asserts the prompt never says "exactly"/"only" N and tells the model to open a new label for unlisted voices.

## Data model
No schema change in `schema.pg.ts` / `schema.ts` unless the optional count field is approved (then `voice_recordings.expected_speakers INTEGER NULL`, mirrored in both schemas and the SQLite bootstrap).

## API
No new procedure unless the optional field is approved (then an optional `expectedSpeakers` on the existing upload/context mutation).

## UI
None required. Optional: one number input in the pre-upload context step (RTL, `.input` class).

## Out of scope
- Second-pass speaker correction after transcription (option C) and neural diarization (option D).
- Changing the self-voice detection heuristic.

## Open questions
1. ~~Optional "כמה אנשים בחדר" input~~ — decided: no input field. The count is derived from chosen people / invitees and used only as a minimum ("at least N"), so a wrong or low number cannot lock the model out of finding more speakers. No schema or UI change.
2. Is it acceptable that transcription of already-completed recordings is unchanged (only new and re-transcribed ones benefit)?
