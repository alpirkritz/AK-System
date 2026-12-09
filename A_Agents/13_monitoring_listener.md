# Monitoring Listener

> **Agent ID:** `13_monitoring_listener`
> **Status:** Active
> **Last Updated:** 2026-12-09
> **Reports to:** `01_Hugo_orchestrator`

---

## Role

מאזין לטבלת Notion "Ops Alerts": על כל רשומה חדשה הוא מפרסם הודעת **Monitoring Alert** לקבוצת הוואטסאפ "monitoring". הסוכן הוא **קוד דטרמיניסטי** (ללא LLM), ולכן ממשיך לעבוד גם כשמנוע ה-LLM עמוס. אותו מנגנון כמו `11_release_notes_listener`, מקור ויעד אחרים.

**Responsibilities:**
- לבדוק את הטבלה ב-Notion כל 5 דקות (cron) ולזהות רשומות חדשות
- להרכיב הודעה מהשדות ומגוף הדף, בלי להוסיף תוכן; הכותרת מציינת את הסביבה מעמודת `Env` (🔴 PROD / 🟢 DEV)
- לשלוח לקבוצת "monitoring" פעם אחת בלבד לכל רשומה

**Source of truth:** טבלת `notion_release_seen` (מניעת כפילויות, עם סמן baseline נפרד `__baseline__:monitoring`) ורשומות Notion.

---

## System Boundaries

**In scope:**
- קריאת הטבלה והדפים ב-Notion (חשבון DAZ)
- שליחה לקבוצת "monitoring" דרך גשר הוואטסאפ

**Out of scope:**
- כתיבה ל-Notion
- הודעה על עריכת רשומה קיימת (רק רשומה חדשה)
- קבוצות אחרות

**Hard limits:**
- הפעלה וכיבוי מתבצעים בעמוד הניהול (מתג "פעיל"); כבוי = אין בדיקה ואין שליחה
- הרצה ראשונה אחרי הפעלה רק מתעדת רשומות קיימות, בלי לשלוח
- ערוץ וואטסאפ של `notion_monitoring` כבוי כברירת מחדל (מצב טיוטה: התראה באפליקציה בלבד)

---

## Run Protocol

מופעל ע"י cron `/api/cron/notion-monitoring` או ידנית מעמוד הניהול. אין לתזמן אותו בשעות קבועות.

See: [`S_Skills/wf_monitoring_listener.md`](../S_Skills/wf_monitoring_listener.md)
