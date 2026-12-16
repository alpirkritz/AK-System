# Voice: repair recordings that lost their first chunk

## Goal
A browser recording whose first MediaRecorder chunk never reached the server starts mid-stream (no EBML header). ffmpeg fails with "EBML header parsing failed" and the recording could not be transcribed ("פיצול ההקלטה לקטעים נכשל").

## Acceptance criteria
- Before transcription/retry, a `audio/webm` file not starting with `1A 45 DF A3` is repaired in place: header borrowed from the newest healthy webm in the voice dir + the file from its first Cluster on. Repair is accepted only if ffmpeg decodes the result.
- The original is kept as `<file>.orig`. Healthy files, other formats, and failed repairs leave the file untouched.
- "נסה שוב" on an already-failed recording works without re-upload.

## Data model / API / UI
None.

## Out of scope
Finding why chunk 0 is missing from the browser's local copy (IndexedDB); audio before the first full cluster is unrecoverable.
