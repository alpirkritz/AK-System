# WhatsApp real-time ingest: no lost messages, live commitments

> **Slug:** `whatsapp-realtime-ingest`
> **Status:** Implemented on branch `feat/whatsapp-realtime-ingest` — not deployed
> **Last Updated:** 2026-12-07
> **Builds on:** `whatsapp-bridge-self-healing`, `whatsapp-bridge-health-alert`, `whatsapp-dm-commitment-scan`, `whatsapp-group-commitment-scan`, `whatsapp-history-ingestion`

## Goal

Two complaints: commitments arrive late, and WhatsApp feels less smooth than Slack/Outlook.

The first draft of this spec was written against a stale checkout and proposed reconnect backoff,
a disconnect log, a liveness watchdog and a health alert. **`main` already has all of that**
(`connection-health.ts`, `whatsapp-bridge-self-healing`, `/api/cron/whatsapp-health`). This spec is
only the part that was still missing:

1. **Lost messages.** The 1:1 and group capture queues lived in memory only, so a bridge restart or
   deploy dropped whatever AK had not acknowledged yet.
2. **Late commitments.** A message waited for the bridge's 60 s flush tick, then for the 10-minute
   commitment cron (worst case about 11 minutes).

Baileys stays. There is no cookie-style WhatsApp Web session that could live on EC2 the way Slack's
does; a headless browser would be the same linked device with a heavier layer on top.

## Acceptance criteria

### Bridge (`apps/whatsapp-bridge`)
- [x] Both capture queues are mirrored to the config volume (`queue-dm.json`, `queue-group.json`,
      atomic write, 500 ms debounce) and reloaded on start. Snapshots are opt-in
      (`enableQueueSnapshots()` in `index.ts`), so tests never touch the disk.
- [x] A batch drained for a flush stays in the snapshot until AK acknowledges it (2xx); a crash
      mid-flush replays it. AK dedupes on `(chat, wa message id)`, so a replay is safe.
- [x] A live captured message schedules a flush within 2 s. The 60 s tick stays as the retry loop.
      Flushes are serialized (no overlapping runs). History-sync messages do not use the fast path.
- [x] `/status` gains `queueDepth: { dm, group }` (includes unacknowledged in-flight messages).

### Live commitments (`packages/api`, `apps/web`)
- [x] `scanDmCommitments(db, now, { personIds })` scans only the given people. Without it the cron
      behaves exactly as before.
- [x] `ingestDmMessages(db, messages, { onLivePeople })` reports the people who got a new message
      that is live: not `historySync`, and newer than 6 h (`COMMITMENT_LIVE_WINDOW_MS`, same as
      `COMMITMENT_FRESH_HOURS`). `DmIngestMessage.historySync` was added (the bridge already sent it).
- [x] `POST /api/whatsapp/dm/ingest` schedules a scan of those people; `POST
      /api/whatsapp/messages/ingest` schedules the group scan. Neither waits for it: the bridge
      gets its ack as soon as the rows are stored.
- [x] Debounce per key (20 s quiet period, `WHATSAPP_LIVE_SCAN_DELAY_MS`): a burst is one scan; a
      message that lands mid-scan queues exactly one follow-up; runs of one key never overlap.
- [x] The cron routes and the live trigger share one lock per kind (`withDmScanLock`,
      `withGroupScanLock`), so one chat is never classified twice at once. Duplicate proposals are
      already impossible: `proposeCommitments` skips a source message that has a row in any status.
- [x] Group gate: the group scan is cursor based (only messages newer than the last scan), so after
      the quiet period it runs in full, which is cheap and cannot move the cursor past another
      group. It only wakes when a new message passes `detectCommitmentsHeuristic` or hits one of
      that group's `keywords`. 1:1 allowlisted chats have no gate.
- [x] Notification path unchanged: `freshCommitments` → `buildCommitmentNotification` →
      `createNotification` (`/commitments`).
- [x] Kill switch: `WHATSAPP_LIVE_SCAN=off`. The 10-minute crons stay as the safety net.
- Target: P95 from "message reaches the bridge" to "commitment visible" under about 60 s
  (2 s flush + 20 s debounce + classification). Not yet measured in prod.

## Data model / tRPC / UI

None. No schema change, no new procedure, no UI. (The health table and settings card from the first
draft are dropped: `/api/cron/whatsapp-health` and the existing status UI cover them.)

## Known limits

- The group gate reuses the Hebrew-verb heuristic, which misses polite requests such as
  "אפשר לשלוח לי…?". Those groups are still picked up by the 10-minute cron.
- A DM scan re-reads the person's window since the last nightly summary on every run (existing
  behavior of `scanDmCommitments`), so cost grows with how long a chat has been active that day.
  The debounce keeps it to one call per burst.
- Debounce state is in process. A web restart inside the 20 s window falls back to the cron.
- Queue snapshot loses at most the last 500 ms of captured messages on a hard crash.

## Tests

- Bridge: `queue-snapshot.test.ts` (opt-in, restore after restart, in-flight kept until ack, depth).
- API: `live-scan.test.ts` (debounce, mid-scan rerun, serial lock, gate); `whatsapp-dm.test.ts`
  (scoped scan, live-only `onLivePeople`).

## Out of scope

- Replacing Baileys, a headless-browser session, the official Business API.
- Sending messages or replying to commitments automatically.
- Changing what is captured (allowlist and watched-group privacy boundaries are unchanged).
- Fixing the root cause of disconnects: read `disconnects` in the bridge `/status` first.

## Open questions

1. Groups: is the heuristic + keyword gate acceptable, or should every burst be scanned?
2. Debounce 20 s: shorter is faster but splits a thought across Gemini calls.
