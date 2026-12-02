# ARO Mobile — Web look, web functionality, keyboard-safe fields (1.1.0)

> **Slug:** `mobile-web-parity-v2`
> **Status:** Implemented on request (owner asked for the change and the APK in one go)
> **Parents:** [`mobile-web-parity.md`](./mobile-web-parity.md), [`mobile-full-parity.md`](./mobile-full-parity.md), [`mobile-persistent-tab-and-keyboard.md`](./mobile-persistent-tab-and-keyboard.md)
> **Detected stack:** `next-trpc-monorepo` (mobile: Expo SDK 56, React Native 0.85)
> **Last Updated:** 2026-11-30

## Goal

The ARO phone app should look like the web app and do what the web app does, and the on-screen keyboard must never cover the field being typed in. Everything else stays as it is. The result ships as an Android APK that installs as an update over the existing ARO (`com.alpir.helm`).

## User stories

- As the owner, I open the phone app and it reads as the same product as the web: same typeface, colours, icons, corner radii, labels and navigation order.
- As the owner, whatever I can do on a web page I can do on the matching phone screen, unless it only makes sense on a desktop.
- As the owner, when I tap any text field the field stays visible above the keyboard, on every screen, sheet and modal.
- As the owner, I install the new APK over the old one and keep my login and data.

## Acceptance criteria

### Keyboard
- [ ] A focused field in a scroll view is scrolled fully above the keyboard, also when the scroll view starts below a header or inside a form sheet. (Root cause of the old bug: React Native's `scrollResponderScrollNativeHandleToKeyboard` assumes the scroll view starts at the top of the screen, so the field stayed hidden by exactly the header / sheet offset.)
- [ ] Moving focus to another field while the keyboard is already open brings that field into view too.
- [ ] A field that is already visible does not make the list jump.
- [ ] Every modal with a text field lifts above the keyboard.

### Look
- [ ] Typeface is Heebo (the web's font) across the app, including tab labels and headers.
- [ ] Tab bar and header use the web's lucide line icons; tab bar colours match the web's bottom bar.
- [ ] "עוד" is the web's 3-column icon grid, same destinations and order (plus the phone-only "ייבוא הקלטה"), with the settings rows and the app version below.
- [ ] Theme has the web's missing tokens (input surface, raised surface, pill, strong border, nav divider, faint text, danger); cards radius 12, buttons and inputs radius 8, pills radius 20, sheets radius 16.
- [ ] Chat bubbles use the web's colours, with time and source tag.

### Functionality (phone screens gain what the web page has)
- [ ] Global "+" quick-add task button, like the web's FAB.
- [ ] Dashboard: date in the header, cross-domain insights card with טיפלתי / לא עכשיו / לא רלוונטי / לא נכון, "חייבים לי" above meetings, create task / meeting / calendar shortcuts.
- [ ] Tasks: sort control with the web's sort keys and the saved default, project and meeting pills on rows; form gains project, related meeting, related people, default due date today.
- [ ] Meetings: search, quick filters, time buckets, "חסר תאריך"; form gains project, type, recurrence, participants; detail gains tasks, attendees, prep, insight, series instances.
- [ ] Calendar: event detail sheet, date navigation, week range.
- [ ] People: create, full contact fields, call / mail / LinkedIn, what I owe them, meeting history, filters, sort, paging.
- [ ] Projects: card grid, colour and world, roster, meetings, tappable tasks.
- [ ] Relationships, commitments, waiting, memory, updates, finance, recordings, agents, settings: the gaps listed in the reviewer report.

### Bugs fixed on the way
- [ ] Saving a task from the phone no longer clears its meeting and project links.
- [ ] Saving a meeting from the phone no longer fails on empty notes or wipes recurrence, project, type and series.
- [ ] The project "תיאור" field that was never saved is gone.
- [ ] Tasks created from a meeting's action items are linked back to those items.
- [ ] "מה חשוב עכשיו?" opens the same general chat as the web, and Hugo is not listed twice in the agent picker.

### Release
- [ ] `version` 1.1.0, Android `versionCode` 12 (previous build: 1.0.10 / 11), same package and the same EAS keystore, so it installs as an update.
- [ ] `pnpm --filter @ak-system/mobile lint` passes; mobile unit tests pass.

## Data model

None. No change to `schema.pg.ts` or `schema.ts`.

## tRPC API

None added. The phone only calls procedures that already exist on `main` (= release-20, what production runs), so the APK does not depend on a server deploy.

## UI surface

`apps/mobile` only: `app/**`, `components/**`, `lib/**`, `app.config.ts`, `package.json`.

New native dependencies (hence a new binary, not an OTA): `expo-font` + `@expo-google-fonts/heebo` (typeface), `react-native-svg` + `lucide-react-native` (icons).

## Out of scope

- Desktop-only web features: VAT bulk folder import and Excel export, invoice print view, sales-document editor, bank-credential entry and captcha, WhatsApp QR pairing, Slack OAuth, harness diagnostics, tab-audio capture.
- Web preferences that live only in the browser's localStorage (conflict settings, sync calendars, timezone) — no server copy to share.
- Any change to the web app, the API or the database.
- iOS build.

## Open questions

- Nothing here could be run on a device from the build machine (no emulator). The first install on the phone is the real acceptance test for the keyboard and the font.
