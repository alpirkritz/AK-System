# Release notes Dev/Prod split + commitment notifications switch

## Goal
Reduce notification noise, all controlled from Settings ▸ התראות:
1. Release notes get the same Dev/Prod separation as Monitoring — separate channel settings (WhatsApp / app push) per environment.
2. "New commitments found" notices become a notification type the owner can turn off, or leave in-app only, or also push.

## Acceptance criteria
- Release `Env=Dev` uses type `notion_release_notes_dev` (default WhatsApp on, push off); any other Env (Prod, staging, empty) uses the existing `notion_release_notes` (id kept so saved settings carry over).
- WhatsApp group delivery and the push both follow the per-record type.
- New type `commitment_proposed` (push channel only, default push off). `enabled=false` → no in-app row and no push; `enabled=true` → in-app row; `push=true` → also phone push.
- All six commitment-notice call sites go through `notifyCommitments`. Items still land in /commitments regardless.

## Data model
None. Catalog entries in `notification-preferences.ts`; rows are created by the existing preferences UI.

## API / UI
No new procedures. The settings page renders catalog entries automatically.

## Out of scope
Other notifications; Dev/Prod for other agents.

## Open questions
Default for commitment push is off (previously there was no push at all, only an in-app row).
