# WhatsApp: capture 1:1 chats for every contact with a phone + health-alert debounce

> **Slug:** `whatsapp-dm-all-contacts-and-health-debounce`
> **Status:** Implemented (not deployed)
> **Created:** 2026-12-03

## Goal

1. A brief WhatsApp reconnect (e.g. `503 Stream Errored`, back in ~4s) must not raise "הגשר לוואטסאפ לא עובד".
2. 1:1 chats stop being dropped. Today a 1:1 message is stored only if the person has `captureWhatsapp` on **and** the bridge knows the chat's phone. Production logs show many `LID chat without a phone pair` lines and `No matching sessions found` errors for private chats. The owner's phone book (Google Contacts) already holds the numbers, so every contact with a phone becomes a person and is captured.

## Background (verified 2026-12-03 on EC2, read-only)

- Bridge connected; `dmAllowlist: 97`, `watchedGroups: 70`; two disconnects in an hour (500, 503), each auto-reconnected.
- `whatsapp-health.ts` polls every 15 min; one poll landing inside a reconnect window saw `connected:false` and alerted at once.
- `dm-capture.ts` resolves `@lid` → phone only from the contact store or from `sender_pn`/`peer_recipient_pn` stanza attributes; chats lacking both are ignored.
- `google-contacts-phone-fill` deliberately kept unmatched Google contacts out of the CRM. This spec reverses that for contacts that have a phone number.

## User stories

- As the owner, I do not get a failure alert for a reconnect that heals itself in seconds.
- As the owner, every private chat with someone in my phone book is saved without enabling it person by person.
- As the owner, a contact I do not want tracked can be switched off (or marked `ignored`) and is then never captured.

## Acceptance criteria

### Health debounce
- [ ] When the first probe says `connected:false` or the bridge is unreachable, the check waits `RECHECK_DELAY_MS` (20 s) and probes once more in the same run. Only a second failure produces an alert.
- [ ] `needsRepair` and the `stale` verdict are not re-probed (they are not transient).
- [ ] If the second probe is healthy, no alert and no incident is opened.
- [ ] Unit tests cover: transient failure → no alert; persistent failure → alert; unreachable then reachable → no alert.

### All contacts with a phone
- [ ] A "import all phone contacts" action creates a `people` row (status `unconfirmed`) for every Google contact with a phone that matches nobody (matched by normalized phone first, then the existing email/name rules). Duplicates by normalized phone are never created.
- [ ] Phones are stored normalized to the `972…` JID form used by the allowlist.
- [ ] `captureWhatsapp` defaults to on for people created by this import. People with status `ignored` are never captured.
- [ ] The DM allowlist is pushed to the bridge once after the import.
- [ ] The user sees a preview with counts (new, matched, skipped-ambiguous) before applying; nothing is written until confirmed.

### LID resolution
- [ ] After each allowlist push and after each reconnect, the bridge resolves every allowlisted phone to its `@lid` (via Baileys' LID mapping / `onWhatsApp`), and stores the pair in `dm-lid-map.json`.
- [ ] A message from an `@lid` chat whose phone is in the allowlist is stored even when the stanza carries no phone attribute.
- [ ] `LID chat without a phone pair` is logged once per chat, not per message.
- [ ] Chats not in the allowlist are still ignored (unchanged).

## Data model

No schema change expected (`people.phone`, `people.captureWhatsapp`, `person_external_ids` exist in `schema.ts` and `schema.pg.ts`). If a normalized-phone index is needed, add it to both files and the SQLite bootstrap.

## API / bridge

- `packages/api/src/services/whatsapp-health.ts`: add the re-probe.
- `packages/api/src/routers/contacts.ts` (or the existing phone-fill router): `previewAllPhoneContacts`, `applyAllPhoneContacts`.
- `apps/whatsapp-bridge/src/dm-capture.ts` + `whatsapp-client.ts`: proactive LID resolution.

## UI surface

Extend the existing Google phone-fill dialog in settings with an "ייבוא כל אנשי הקשר עם טלפון" step. RTL, existing `.btn`/`.card` classes. No new page.

## Out of scope

- Backfilling old 1:1 history (capture is from now on, as today).
- Fixing Signal-session decrypt failures themselves; this only removes the drop caused by a missing phone pair.
- Group capture, retention rules (90-day expiry applies unchanged to the new chats).

## Decisions (2026-12-03)

1. Capture is **on by default** for every imported contact (from the import moment, no backfill).
2. Imported people stay `unconfirmed` (hidden from the main list) until their first stored message promotes them to `confirmed`.
3. The ~15 min disconnect pattern is not investigated here; the debounce covers the alert.
