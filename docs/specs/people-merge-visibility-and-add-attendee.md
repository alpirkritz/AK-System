# People: merged contacts stay visible, faster page, add attendee after a meeting

## Goal
1. After "מזג", the merged person must remain reachable in אנשי קשר (today they can vanish).
2. The People page loads fast.
3. On a meeting page the owner can add attendees after the fact, including someone not yet in the list ("הוסף חדש").

## Findings
- `people.merge` deletes the *source* row (by design) and repoints its links to the target. It never touches the target's `status`.
- `people.list` / `people.listPaginated` show only `status = 'confirmed'`. `people.search` (used by every merge picker) returns **all** statuses, so merging into an `unconfirmed` or `ignored` person hides the result everywhere. The duplicates page can also keep an unconfirmed side.
- `people.findDuplicates` runs an O(n²) pass with Levenshtein on every People page load, with no server cache.
- `MeetingAttendees` only lists attendees (and a tag bulk-add). There is no picker; the reusable `MeetingPeoplePicker` (with create) exists but is only used in the meeting modal and the circle card.

## Acceptance criteria
- Merging always leaves the target `confirmed`.
- Merge pickers (review queue, person drawer) only offer non-ignored people.
- `findDuplicates` result is cached for 5 minutes and dropped on merge / not-duplicate / person create, update.
- Meeting page attendees card has a picker: search, select to attach, remove to detach, and "צור ״…״ באנשים" creates a confirmed person and attaches them.

## Data model
None (neither `schema.pg.ts` nor `schema.ts`).

## tRPC
- `people.search` gains optional `excludeIgnored: boolean`.
- `people.merge`: sets target `status = 'confirmed'`.
- Existing `people.create`, `meetings.attachPerson`, `meetings.detachPerson` reused.

## UI
`MeetingAttendees` embeds `MeetingPeoplePicker`; RTL, existing design-system classes.

## Out of scope
Recovering previously merged-away source rows (deleted); soft-delete/undo for merge; a screen for ignored people.

## Open questions
Whether to add merge undo.
