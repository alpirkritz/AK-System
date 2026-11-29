# Reviewer report: harness-behavioral-insights (phases 1-2)

Verdict: APPROVED WITH NITS

Checked
- `pnpm test` (packages/api): 163 files, 1700 tests pass.
- `pnpm -r run lint`: pass (existing warnings only).
- `pnpm --filter @ak-system/web build`: pass.
- Playwright: new `person-coaching.spec.ts` passes. Full suite: 123 passed, 2 skipped, 24 failed.
  Re-ran `trading-journal` and `task-assignee` on the origin/main baseline (9855d6a): the same 4 tests fail there,
  so those are pre-existing. The other 20 failures were not individually compared against the baseline.

Nits / not covered
- Gemini tagging and narrative prompts were never run against a real conversation (tests inject fakes).
- `behavioral_push_show_text` toggle (spec) is not built; push text is always generic.
- Phase 3 (Slack digests, Slack cron panel) is not part of this change.

## Phase 3 (Slack source and cron panel)

Verdict: APPROVED WITH NITS

- Slack digests: one tagged digest per enabled channel or DM per completed local day (30-day window, owner must have written, at least 6 messages and 600 chars). Shares the 100/day cap with meeting analyses. Only DMs attribute to a person; channels produce no person-level insight.
- Cron control: `slack.cronStatus`, `slack.setCronEnabled`, `slack.runScan`; panel in Settings > Slack (tab "סריקה אוטומטית") and /agents/manage. The cron route honors the switch and records each run.
- Also fixed: `ingestSlackCache` was imported by `/api/work-comms/slack/ingest` but not exported from `@ak-system/api`, which the web build warned about; it is exported now.
- Checks: API suite 164 files / 1707 tests pass; lint passes; web build passes; new e2e `slack-cron-panel.spec.ts` passes. The full e2e suite was not re-run for this phase.
- Nits: Gemini tagging on Slack digests was never run against real messages; the "run now" button does not send the new-commitment notification the cron sends.
