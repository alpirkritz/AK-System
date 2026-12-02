# Review — mobile-web-parity-v2 (ARO 1.1.0, versionCode 12)

**Verdict: APPROVED WITH NITS** — not run on a device; first install on the phone is the acceptance test.

Spec: [`docs/specs/mobile-web-parity-v2.md`](../docs/specs/mobile-web-parity-v2.md). Scope: `apps/mobile` only (+ `pnpm-lock.yaml`). No change to `packages/*`, `apps/web` or the database; the phone calls only procedures that exist on `main` (= release-20).

## What was checked

| Check | Result |
|---|---|
| `pnpm --filter @ak-system/mobile lint` (`tsc --noEmit`) | pass, 0 errors |
| Mobile unit tests (`cd apps/web && npx vitest run ../mobile/lib`) | 16 files, 134 tests pass |
| `npx expo export --platform android` (Metro + Hermes bundle) | builds, 7.1 MB |
| `npx expo prebuild --platform android` (generated folder removed afterwards) | Heebo registered as one family with weights 300–700; `versionCode 12`, `versionName 1.1.0` |
| FCM credentials (`scripts/check-helm-fcm.sh`) | present |
| Production API (`/api/health` on the baked-in URL) | 200 |
| Two independent read-only code reviews (tRPC inputs vs routers, data-dropping mutations, React / Router / RN runtime, keyboard, font config) | no crash or contract mismatch; 14 defects found, 12 fixed (below) |

Not run: `pnpm test` (API) and `pnpm e2e` (web) — nothing they cover changed. Web lint/build — web untouched.

## Defects found in review and fixed

- Person and task screens: a failed load left an editable empty form whose save overwrote the real record. Both now refuse to save an unloaded form.
- Person task-status picker used a 7-button Alert (Android shows 3). Now a sheet with all statuses.
- Global "+" overlapped the People screen's own "+".
- "מה חשוב עכשיו?" could go to the last specialist agent. Now always the general chat.
- Chat background refresh could drop the bubble of a message being sent and hide send errors.
- Calendar: quick prev/next could show an older range's events.
- Dashboard toggle on a task deleted elsewhere could crash the list (also on `main`).
- Amount parsing read `1,234.50` as 1.23.
- "Last contact" filter was a day off just after midnight.
- Speaker sample kept playing after "עצור" during a seek.

## Nits left open

- A tag typed in the person form but not confirmed with Done is not saved.
- Commitment sheet: if linking fails after the task was created and the sheet is closed, reopening creates a second task.
- Editing a VAT entry whose stored category is not one of the 12 known labels opens on the first category (same as the web form).
- A manual / Notion meeting that sits in a series with `recurring = null` loses its series on save — server behaviour in `meetings.update`, same on the web.

## Not verifiable here

- Keyboard behaviour, the font, the icon rendering and nested pickers (a sheet opened from inside a modal form) on a real Android device.
- Left out on purpose (desktop-only or browser-local): see "Out of scope" in the spec, plus the per-screen "skipped" items — memory link editor, people company filter and bulk actions, duplicates page, finance documents / imports / donut, WhatsApp and Slack settings, calendar month grid, camera capture for invoices (file picker is used).
