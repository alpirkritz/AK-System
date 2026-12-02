# Voice speaker sample plays from the wrong place

> **Slug:** `voice-sample-seek-fix`  **Status:** Implemented  **Last Updated:** 2026-12-02

## Goal
In "מי מדבר?" the "השמע דגימה" button must start at the quoted segment.

## Cause (verified)
Browser recordings are MediaRecorder webm: `ffprobe` shows `duration=N/A` and no seek index. A browser cannot seek exactly in such a file, so setting `currentTime` lands elsewhere even when the quoted start/end are right. (Range requests were already supported; they do not fix a missing index.) A lossless remux (`ffmpeg -c copy`) of a real local recording turns `N/A` into the real duration.

## Acceptance criteria
- [x] `/api/voice/:id/audio` serves a seekable remux of webm/ogg recordings (cached next to the original as `<file>.seekable.webm|ogg`; the original is never changed).
- [x] ffmpeg missing or failing falls back to the original file.
- [x] m4a / mp3 / wav are served unchanged.
- [x] Vitest: container detection, remux adds duration, fallback.

## Out of scope / known limit
Segment start/end come from the transcription model. If it timed a quote badly, the sample is still off even with a perfect seek; that needs a separate fix (snapping to detected speech).
