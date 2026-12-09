# Report — gcp-cost-watch

**Spec:** `docs/specs/gcp-cost-watch.md` · **Branch:** `feat/gcp-cost-watch` (AK-System-clean, off `main` @ 4ce7ee2) · **Not committed.**

## Verdict: APPROVED WITH NITS (self-review — not yet run against live Notion)

## What was built
- `packages/api/src/services/gcp-cost-watch.ts` — pure `evaluateCosts` / `evaluateWithContinuity` / `formatMessage`, Notion row parsing, `runGcpCostWatch(deps)`, live Notion list function. **No LLM, no new DB table** (per Alpir's decision: read straight from Notion; "ongoing since" is re-derived from the rows; once-a-day guard = existing `notification_preferences.last_sent_at`).
- `apps/web/src/app/api/cron/gcp-cost-watch/route.ts` — cron at 07:30 UTC (+ no-op retry 08:30), `?dry=1` / `?force=1`.
- Notification type `gcp_cost_watch`, API export, crontab line (`30 7,8 * * *` UTC).

## Checks
| Check | Result |
|---|---|
| New Vitest (`gcp-cost-watch.test.ts`, 26 tests, fixtures from the real 2026-11-26 → 12-09 export) | pass |
| `settings.test.ts`, `notification-preferences.test.ts` (type catalog changed) | pass |
| `pnpm -r run lint` | pass (only pre-existing warnings; none in touched files) |
| `pnpm --filter @ak-system/web build` | pass; `/api/cron/gcp-cost-watch` compiled |
| `tsc --noEmit -p apps/web` | ~3,870 baseline cascade errors (Postgres|SQLite union type); **0** in `gcp-cost-watch*` |
| Playwright e2e | not run — no user-facing flow |

## Backtest on the real data (as encoded in tests)
Spike fires 12-03 … 12-06 and 12-08, quiet on 12-07; 12-01/12-02 are not evaluated (<7 days of history). Level shift on 12-08 reads "מאז 1.12". New service: Document AI on 12-07. Net guard fires on 12-01 (net ₪34.7 on 11-30). ₪0.00 rows never flag.

## Nits / not verified
1. **Never run against live Notion.** Property names/types (`Key`, `Date`, `Project`, `Service`, `Cost`, `Net Cost`, `Currency`, `Last Synced`) are taken from the CSV export; the Notion filter uses the `Date` property. Use `POST /api/cron/gcp-cost-watch?dry=1` first.
2. **Notion account label defaults to `DAZ`** (same as release notes; override `GCP_COST_NOTION_ACCOUNT`). The cost DB must be shared with that integration — or add `GCP_COST_NOTION_DB_ID`.
3. "ראשוני" tag will usually show at ~09:30 (rows are synced <24h after the day ends); cosmetic.
4. Baseline is only ~13 days old, so early alerts (12-08 at ×1.55) are partly an artifact of short history; they settle as history grows.
5. Production deploy is separate (this branch is unmerged; deploy only from AK-System-clean per project notes).
