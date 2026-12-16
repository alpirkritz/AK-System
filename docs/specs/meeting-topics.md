# Meeting topics — "לדבר על" לפגישה הבאה

> **Slug:** `meeting-topics`
> **Status:** Implemented (see "Implementation notes")
> **Last Updated:** 2026-12-16

## Goal

היום אין מקום לסמן "זה משהו שאני רוצה להעלות בפגישה הבאה עם איציק / בפגישת המנהלים". המחשבה עולה כשהפגישה עוד לא קיימת ביומן, ואז היא הולכת לאיבוד או נכתבת בהערות כלליות. המטרה: כלי **אישי** קטן — רשימת נושאים שמעוגנת ב**אדם** או ב**סדרת פגישות** (לא בפגישה ספציפית), מופיעה בראש עמוד הפגישה כשהפגישה המתאימה מגיעה, ומאפשרת בזמן הפגישה לסמן מה נדון, מה נדחה ומה הפך למשימה. נושא שנדחה עובר לבד לפגישה הבאה.

הכלי חייב לעבוד בלי תלות בהרלד או בעוזר הקולי: הוספת נושא היא טקסט ידני, שתי שניות.

## User Stories

- כמשתמש, אני רוצה להוסיף נושא "לדבר על" מכרטיס אדם או מסדרת פגישות, כדי לתפוס מחשבה לפני שהפגישה בכלל ביומן.
- כמשתמש, אני רוצה להוסיף נושא תוך כדי צפייה בעמוד פגישה, כדי להכין את הפגישה הזו או את הבאה אחריה.
- כמשתמש, אני רוצה לראות בראש עמוד הפגישה את כל הנושאים הפתוחים שמתאימים לה (לפי משתתפים וסדרה), כדי שלא אשכח אותם.
- כמשתמש, אני רוצה לסמן בזמן הפגישה כל נושא כ"נדון", "נדחה" או "הפך למשימה", כדי שהרשימה תשקף מה באמת קרה.
- כמשתמש, אני רוצה שנושא שנדחה יופיע בפגישה הבאה המתאימה, ושאראה כמה פעמים הוא כבר נדחה.
- כמשתמש, אני רוצה שהנושאים יהיו פרטיים שלי בלבד.

## Acceptance Criteria

- [ ] קיימת טבלה `meeting_topics` (שני הסכמות) והיא נוצרת ב-SQLite דרך בלוק ה-bootstrap.
- [ ] נושא מעוגן בדיוק באחד מהשניים: `personId` או `seriesId` (נאכף ב-Zod; לא שניהם ולא אף אחד).
- [ ] `meetingTopics.listForMeeting({ meetingId })` מחזיר לפגישה עתידית או נוכחית את כל הנושאים עם `status = 'open'` שמתאימים לה: `seriesId` שווה ל-`meetings.seriesId`, או `personId` נמצא ב-`meeting_people` של הפגישה.
- [ ] לפגישה שעברה מוחזרים הנושאים שטופלו בה (`handledMeetingId = meetingId`) בלבד, כדי לשמש תיעוד ולא להציף נושאים שלא קשורים.
- [ ] `setStatus` עם `discussed` או `converted` מסמן את הנושא כסגור ושומר `handledMeetingId` ו-`handledAt`.
- [ ] `setStatus` עם `deferred` משאיר את הנושא `open`, מגדיל `deferredCount` ב-1 ושומר `lastDeferredMeetingId`; באותה פגישה הנושא מוצג כ"נדחה" ולא נספר שוב, ובפגישה המתאימה הבאה הוא מופיע כפתוח.
- [ ] `convertToTask` יוצר משימה (`tasks`) עם `title` מהנושא ו-`meetingId` של הפגישה, מסמן את הנושא `converted` ושומר `taskId`.
- [ ] נושא עם `deferredCount >= 2` מציג תג "נדחה N פעמים".
- [ ] בלוק "לדבר על" מופיע בעמוד הפגישה מעל כרטיס ההכנה של הרלד, ולא מוצג בכלל כשאין נושאים ואין שדה פעיל (השדה להוספה תמיד נגיש).
- [ ] ניתן להוסיף נושא מעמוד פגישה: ברירת מחדל מעוגן לסדרה אם יש לפגישה `seriesId`, אחרת לאדם שנבחר מתוך משתתפי הפגישה.
- [ ] ניתן להוסיף נושא מ-`PersonDetailDrawer` (לאדם) ומעמוד/כרטיס סדרה (לסדרה).
- [ ] מחיקת אדם או סדרה מוחקת את הנושאים שלהם (cascade); מחיקת משימה שנוצרה לא משנה את הנושא.
- [ ] כשל בכתיבה מציג שגיאה בממשק ואינו מפיל את עמוד הפגישה.
- [ ] כל הפרוצדורות מוגנות ב-`protectedProcedure`.

## Data Model

טבלה חדשה `meeting_topics`, ב-`packages/database/src/schema.pg.ts` (מקור האמת) ובמראה `packages/database/src/schema.ts`, בתוספת בלוק bootstrap ב-`packages/database/src/index.ts` (מערך הטבלאות, באותו סגנון של `meeting_preps`) וייצוא הטבלה והטיפוסים (`MeetingTopic`, `NewMeetingTopic`) מ-`index.ts`.

```
meeting_topics
  id                      text primary key
  body                    text not null          -- הנושא עצמו, טקסט קצר
  note                    text                   -- הקשר אופציונלי
  person_id               text                   -- FK → people.id, ON DELETE CASCADE, nullable
  series_id               text                   -- FK → meeting_series.id, ON DELETE CASCADE, nullable
  status                  text not null default 'open'   -- 'open' | 'discussed' | 'converted' | 'dropped'
  deferred_count          integer not null default 0
  last_deferred_meeting_id text                  -- FK → meetings.id, ON DELETE SET NULL
  handled_meeting_id      text                   -- FK → meetings.id, ON DELETE SET NULL
  handled_at              text
  task_id                 text                   -- FK → tasks.id, ON DELETE SET NULL
  created_at              text not null
  updated_at              text not null

indexes: person_id, series_id, status, handled_meeting_id
check (SQLite + PG): exactly one of person_id / series_id is not null
```

הערות:
- אין עמודת `owner`/`userId`: המערכת היא משתמש יחיד והנושאים אישיים; הפרטיות נשמרת בכך שהנושאים לא נחשפים באף API ציבורי או בייצוא.
- `dropped` מיועד למחיקה רכה ("כבר לא רלוונטי") כדי לא לאבד היסטוריה.
- ב-SQLite, CHECK על שתי העמודות נכתב בתוך `CREATE TABLE IF NOT EXISTS`; ב-Postgres בהגדרת הטבלה ב-Drizzle (`check`), ושינוי הפרודקשן נעשה ידנית כנהוג.

## tRPC API

Router חדש `packages/api/src/routers/meeting-topics.ts`, נרשם ב-`packages/api/src/index.ts` כ-`meetingTopics`. כולם `protectedProcedure`.

| Procedure | Type | Input (Zod) | Returns |
|---|---|---|---|
| `listForMeeting` | query | `{ meetingId: string }` | `{ open: Topic[], handled: Topic[] }` — כל נושא עם `anchor: { kind: 'person' \| 'series', id, label }` |
| `listForPerson` | query | `{ personId: string }` | `Topic[]` פתוחים |
| `listForSeries` | query | `{ seriesId: string }` | `Topic[]` פתוחים |
| `create` | mutation | `{ body: string.min(1).max(500), note?: string.max(2000), personId?: string, seriesId?: string }` + refine: בדיוק אחד מהשניים | `Topic` |
| `update` | mutation | `{ id, body?, note? }` | `Topic` |
| `setStatus` | mutation | `{ id, action: 'discussed' \| 'deferred' \| 'dropped' \| 'reopen', meetingId?: string }` — `meetingId` חובה ל-`discussed` ול-`deferred` | `Topic` |
| `convertToTask` | mutation | `{ id, meetingId?: string, projectId?: string }` | `{ topic: Topic, taskId: string }` |
| `delete` | mutation | `{ id }` | `{ ok: true }` |

לוגיקת התאמה ב-`listForMeeting`: טוען את הפגישה, את `meeting_people`; אם `date` היא היום או עתידית מחזיר פתוחים לפי `seriesId` או `personId IN (...)`; אם עברה, מחזיר רק `handled_meeting_id = meetingId`. נושאים עם `last_deferred_meeting_id = meetingId` מוחזרים כ"נדחו כאן" ולא כפתוחים.

`convertToTask` משתמש בלוגיקת היצירה הקיימת של `tasks` (לא מכניס שורה בעקיפין בלי לעבור על אותם ברירות מחדל), ועוטף את עדכון הנושא והיצירה בטרנזקציה אחת.

## UI Surface

עיצוב: RTL, ערכת נושא כהה, מחלקות `.card` / `.btn` / `.input` / `.pill` הקיימות. כל טקסט בעברית. נדרשת בדיקת UI Designer.

1. **`apps/web/src/app/meetings/components/MeetingTopics.tsx`** (חדש) — הבלוק בעמוד הפגישה. מוצב ב-`apps/web/src/app/meetings/[id]/page.tsx` בעמודה השמאלית, מעל כרטיס `meeting-prep` (שורה ~449).
   - כותרת "לדבר על" + מונה.
   - כל פריט: תיבת סימון, הטקסט, תג עוגן (שם האדם או הסדרה), תג "נדחה N פעמים" כש-`deferredCount >= 2`.
   - פעולות לכל פריט: ✓ נדון (סימון התיבה), "דחה", "הפוך למשימה", ⋯ (עריכה, ביטול כלא רלוונטי, מחיקה).
   - שדה הוספה בתחתית: טקסט + בחירת עוגן (ברירת מחדל: הסדרה של הפגישה, אחרת האדם הראשון בפגישה), Enter להוספה.
   - נושאים שטופלו בפגישה זו מוצגים מקופלים תחת "טופלו בפגישה" לתיעוד.
   - לא מוצג לאורחים ואינו חלק מייצוא או שיתוף כלשהו של עמוד הפגישה.
2. **`apps/web/src/components/people/PersonTopics.tsx`** (חדש) — רשימה קצרה והוספה מהירה, משולבת ב-`PersonDetailDrawer.tsx`.
3. **כרטיס/עמוד סדרה** — אותה רשימה (`MeetingTopicsList` משותף) במקום שבו מוצגת סדרת פגישות (`CircleCard`/עמוד הסדרה); המיקום המדויק יקבע ב-Dev לפי המבנה הקיים.
4. **הוספה מהירה גלובלית (שלב 2 בתכנון)** — כפתור קבוע בכותרת `DashboardLayout` שפותח חלון קטן: טקסט + בחירת אדם או סדרה (אותו `Combobox` של בחירת אנשים הקיים). ללא ניתוח בינה מלאכותית.

מובייל: בלוק העמוד מגיב לרוחב צר (פעולות בתפריט ⋯); אפליקציית Expo אינה בהיקף.

## Out of Scope

- לכידה בקול או בצ'אט עם הרלד.
- שילוב הרשימה בבריף ההכנה האוטומטי של הרלד (`meeting_preps`).
- כפתור "העלה בפגישה הבאה" ממשימה, התחייבות או הודעת Slack/WhatsApp.
- העברה אוטומטית של "נושאים פתוחים" מסיכום פגישה קודמת.
- הצגת נושאים של משתתפים אחרים, שיתוף, או הרשאות מרובות משתמשים.
- אפליקציית המובייל.
- התראות או תזכורות על נושאים פתוחים.
- נושאים לא מעוגנים (בלי אדם או סדרה).

## Open Questions

1. **פגישה עם כמה אנשים:** נושא מעוגן לאיציק מופיע בכל פגישה שאיציק משתתף בה, כולל פגישות גדולות שבהן זה לא מתאים. האם להסתפק בזה בגרסה הראשונה (וה"דחה" פותר), או להוסיף "רק בפגישות 1:1"?
2. **פגישה מרובת מופעים באותו יום:** אם יש שתי פגישות עתידיות עם אותו אדם, הנושא מוצג בשתיהן עד שמסומן. זו ההתנהגות המוצעת; לאשר.
3. **מיקום תצוגת הסדרה:** לוודא ב-Dev איפה כרטיס הסדרה חי היום כדי לשלב בו את הרשימה, או שמספיק להוסיף רק מעמוד הפגישה.
4. **שלב 2:** האם הכפתור הגלובלי בכותרת, או קיצור מקלדת (`⌘K`-style), או שניהם?

## Implementation notes (deviations from the draft)

- **Worktree:** built on `main` in `/Users/alpir/dev/AK-System-topics` (branch `feat/meeting-topics`); the draft was written against the stale `AK_system` checkout, and every referenced file was re-verified on `main` first.
- **Anchor rule** ("exactly one of person / series") is enforced in the API (Zod refine + existence checks), not as a DB `CHECK`.
- **`task_id`** has no FK (the `tasks` table is declared after this one); it is a plain reference.
- **`convertToTask`** calls `tasksRouter.createCaller(ctx).create` so tasks keep their usual defaults; the task insert and topic update are two statements, not one transaction.
- **`listForMeeting`** returns `{ open, deferred, handled }` — `deferred` holds topics pushed to the next meeting *from this one*, so "בטל דחייה" can undo them. `listOpen` was added for future pickers.
- **`setStatus`**: `deferred` is idempotent per meeting; `reopen` undoes a deferral on an open topic, or reopens a closed one. `dropped` accepts an optional `meetingId`.
- **Series entry point:** a series has no page of its own (its card lives on the meeting page), so series topics are added from the meeting-page block (the picker offers the series first) and from the header quick add. No separate series list was built.
- **Quick add (stage 2):** header button "💬 לדבר על…" (`QuickAddTopic`), person or series picker, no AI.
- **Resolved open questions:** (1) accepted as drafted; (2) a topic shows on every upcoming matching meeting until resolved; (3) see series note above; (4) header button only, no keyboard shortcut yet.

## Follow-up: recurring meetings and the mobile app

- **Recurring meetings ("פגישות חוזרות").** A meeting counts as recurring when `meetings.recurring` is set (it also usually has a `seriesId`). `meetingTopics.create` takes a third anchor, `meetingId`: the topic is anchored to that meeting's series, which is found (same title + recurrence day) or built (`ensureManualSeries`) on demand, and every not-yet-linked occurrence of the same recurring meeting is linked to it. A recurring meeting that never got a `seriesId` still matches its series in `listForMeeting`. `meetingId` on a non-recurring meeting is rejected.
- **Next occurrence, not this one.** On a meeting that is already over, matching topics come back as `pending` ("ממתינים לפגישה הבאה") instead of `open`; they surface as `open` on the next upcoming occurrence. `listForMeeting` also returns `upcoming`, `recurring` and the resolved `seriesId`.
- **Web:** on a recurring meeting the first anchor choice is "פגישה חוזרת: <title>"; the block shows a "ממתינים לפגישה הבאה" group.
- **Mobile (ARO):** `components/MeetingTopicsSection.tsx` on the meeting screen (above the circle card) and on the person screen (below quick add); data layer in `lib/data-topics.ts`. Same actions as web: discussed, defer / undo, to task, not relevant, delete; anchor chips (recurring meeting first, then attendees).
- **Mobile quick add:** header button (MessageSquarePlus) opens the form sheet `app/topic/new.tsx`: topic text + a person or a recurring meeting (`EntityPicker` over `meetings.listSeries` and `people`); saves with `meetingTopics.create`.
- **Mobile recording screen (`app/(tabs)/record.tsx`):** `MeetingTopicsSection` is shown when the recording belongs to a meeting — before starting (when opened from a meeting via `meetingId`) and while recording / paused, below the timer and controls — so topics can be read and ticked off ("נדון", "דחה", "למשימה") while talking. It is not shown during upload/review, nor for a recording without a meeting. The web recording page (`/voice`) is unchanged.
