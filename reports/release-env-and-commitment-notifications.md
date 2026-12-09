# Review: Release Dev/Prod split + commitment notifications switch

Spec: docs/specs/release-env-and-commitment-notifications.md

Verdict: APPROVED WITH NITS

- Tests: notion-release-notes (env→type mapping), catalog test, settings/agents routers — 59 pass.
- Lint clean on touched web files. `tsc` shows only the pre-existing implicit-any cascade from the schema files.
- Nit: no automated test for `notifyCommitments` itself (needs web-push mocks); not exercised on a device.
- Behavior change: commitment notices were in-app-only; they still are by default, push is opt-in.
