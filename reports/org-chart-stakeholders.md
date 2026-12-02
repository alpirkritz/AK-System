# Review — org-chart-stakeholders

**Verdict: APPROVED WITH NITS**

## Verified
- `packages/api` Vitest: 148 files / 1597 tests pass, including 10 new tests in `services/org-chart.test.ts` (subtree import, idempotency, alias/Hebrew/English dedupe, relations to Alpir, nicknames, ambiguous first names, no leak between worlds, multi-world person).
- Scratch-DB import of the real chart: 69 members, 0 ambiguous, 0 alias conflicts, existing "דור פרץ" reused (no duplicate).
- UI (Settings → Workspaces → Org chart) rendered in the browser pane: tree, nicknames shown, title save round-trips through `orgChart.updateMember`.

## Not verified / nits
- No Playwright spec for the new panel; web build and lint were not run. The repo has no working type gate; the only type errors in touched files are the known Postgres|SQLite union cascades.
- Slack capture and email have no LLM summary step in the repo, so nothing was injected there. Hugo, meeting and voice analysis, WhatsApp group/DM digests, morning brief and meeting prep are covered.
- Production: Postgres columns on `person_workspaces` (`title`, `location`, `employment_type`, `stakeholder_notes`) must be added manually; then run the import script on the instance.
- Voice transcription prompt (before any text exists) and the WhatsApp FOMO alert prompt do not get the block.
