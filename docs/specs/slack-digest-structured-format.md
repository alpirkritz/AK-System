# Slack daily digest: structured layout
> **Slug:** `slack-digest-structured-format`
> **Status:** Approved — owner asked for it (2026-12-02)
> **Last Updated:** 2026-12-02

## Goal
The Slack daily digest read as one dense paragraph after a short "לטפל" list, on web and in WhatsApp. It should be scannable: a to-do block, then one heading per conversation with a few short bullets.

## Acceptance criteria
- [x] The digest prompt asks for `*📌 לטפל*` (bullets, omitted when empty) and `*💬 מה קרה*` with a `*<conversation>*` heading and ≤3 one-sentence bullets each, most important first, ≤1800 chars, no prose paragraphs.
- [x] The Slack digest uses the freeform contract (the model's layout is kept), not the JSON story renderer that flattened it.
- [x] The same text renders well in both places: WhatsApp (`*bold*`, `•`) and the in-app card (existing `parseNotificationBody` turns bold-only lines into headings and `•` into bullets).
- [x] `actionCount` (push) counts the bullets under the `לטפל` heading.
- [x] Tests: freeform contract is requested, line structure survives to the delivered text, bullet counting.

## Out of scope
The WhatsApp digest (own prompt editor), per-group summaries, changing the schedule.
