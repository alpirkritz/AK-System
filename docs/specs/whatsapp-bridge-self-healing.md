# WhatsApp bridge self-healing
> **Slug:** `whatsapp-bridge-self-healing`
> **Status:** Implemented — awaiting deploy approval
> **Last Updated:** 2026-12-02

## Goal
Stop the bridge from silently going dead. Today every incident (Nov 12–14 Bad MAC, Dec 1 `405` handshake loop) was found by the 5h health cron, and fixed by hand. The bridge must detect and recover from the common failure modes on its own, and say *why* it dropped.

## Evidence (prod, 2026-12-02)
- Container healthy: 0 restarts, no OOM. Running the 405 fix (`06f6e63`).
- Close handler (`whatsapp-client.ts`) reconnects after a fixed 3s for every code except 401, and never logs the status code, so past drops cannot be diagnosed.
- Docker logs are lost whenever the container is recreated (deploy), so history before a deploy is gone.
- `Bad MAC` / `MessageCounterError` flood the log while `/status` says `connected: true`.

## User stories
- As the owner, a dropped bridge reconnects by itself within minutes without my involvement.
- As the owner, when it cannot recover, I get one alert that says the reason (logged out / version rejected / decrypt failing), not just "no messages for 5h".

## Acceptance criteria
- [x] Every `connection: close` logs `statusCode`, `DisconnectReason` name and message; the last 20 are exposed on `/status` as `recentDisconnects`.
- [x] Reconnect uses exponential backoff (3s → 5min cap), reset after 60s of stable `open`.
- [x] Per-code handling: `440` (replaced) stops reconnecting and reports "another instance uses this session" (reconnecting would fight it forever); `405`/`428`/`408`/`500`/`515` reconnect and re-resolve the WA Web version; `401` unchanged (needs re-pair).
- [x] Decrypt-failure counter: `/status` exposes `decryptFailures10m`. If it exceeds a threshold (default 30) while connected, with no successfully stored message in that window, the socket is restarted once; if it repeats, status reports `needsRepair: true`.
- [x] Liveness: if `open` but no inbound event of any kind for 90 min (07:00–23:00 local; the clock starts at 07:00 so the night never counts), restart the socket, at most once per 3h.
- [x] Docker `healthcheck` on `/health` (visibility only; plain compose does not restart on unhealthy — recovery is the in-bridge socket restart).
- [x] `whatsapp-health` cron includes `lastError`, `recentDisconnects` summary and `needsRepair` in the alert text.
- [x] Vitest covers backoff, per-code decisions and the decrypt-failure threshold.

## Data model
None.

## tRPC API
No new procedures. Bridge `/status` gains: `recentDisconnects`, `decryptFailures10m`, `needsRepair`, `lastOpenAt`. `whatsapp-health` service reads them.

## UI surface
Optional: show the new fields on `/settings/whatsapp`. Not required for this change.

## Out of scope
- Automatic re-pairing (needs a QR scan on the phone).
- Replacing Baileys, moving to the WhatsApp Cloud API (cannot read personal groups) or a third-party service.
- Upgrading Baileys major version (separate, riskier change).

## Open questions
1. Is a local bridge ever run against the same auth as EC2? (`440` would then be the cause of past drops.)
2. Approve auto-restart on decrypt-failure storms, or alert only?
