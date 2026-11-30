/** Hebrew copy for the harness's own health and settings (spec: harness-hardening). */

export type HarnessHealthState = 'never_ran' | 'active' | 'clear' | 'stale' | 'degraded'

/** One line for the dashboard when there are no cards to show and the harness is not healthy. */
export const HARNESS_STATE_NOTICE: Record<'stale' | 'degraded', string> = {
  stale: 'התובנות לא התעדכנו זמן רב — ייתכן שיש דברים שלא נבדקו.',
  degraded: 'חלק מהבדיקות נכשלות — רשימת התובנות חלקית.',
}

export const HARNESS_PUSH_SETTINGS_LABELS = {
  title: 'שעות שקט לתובנות',
  description: 'בשעות האלה לא נשלחות התראות על תובנות. מה שהצטבר נשלח בריצה הראשונה אחרי סוף החלון.',
  quietStart: 'מתחיל',
  quietEnd: 'מסתיים',
  dailyMax: 'מקסימום התראות ביום',
  save: 'שמירה',
  saved: 'שעות השקט נשמרו',
} as const

/** Copy for the insight card's actions (spec: harness-hardening, sections F and K). */
export const HARNESS_CARD_LABELS = {
  insights: 'תובנות חוצות-תחומים',
  maintenance: 'תחזוקה',
  acted: 'טיפלתי',
  notNow: 'לא עכשיו',
  notRelevant: 'לא רלוונטי',
  wrong: 'לא נכון',
  confirm: 'אישור',
  cancel: 'ביטול',
  closeCommitment: 'סגור גם את ההתחייבות',
  closeCommitments: 'סגור גם את ההתחייבויות',
  neverAbout: 'אל תציג שוב על',
  returned: 'חזר',
  stillOpen: 'עדיין פתוח',
  newSince: 'חדש מאז שסגרת',
  openCard: 'פתח כרטיס',
  openProject: 'פתח פרויקט',
  basedOn: 'מבוסס על:',
  collapse: 'צמצם',
  more: 'עוד',
  weakened: 'הוחלש',
  weakenedHint: 'סוג תובנה שנדחה ברוב הפעמים — הוחלש אוטומטית',
} as const

export const HARNESS_SNOOZE_OPTIONS: { days: 1 | 3 | 7; label: string }[] = [
  { days: 1, label: 'מחר' },
  { days: 3, label: '3 ימים' },
  { days: 7, label: 'שבוע' },
]

/** Hebrew names of the insight kinds, for the diagnostics page. */
export const HARNESS_KIND_LABELS: Record<string, string> = {
  stale_commitment: 'התחייבויות ישנות',
  cooling_with_open_loop: 'כדאי לקבוע 1:1',
  silent_before_meeting: 'שתיקה לפני פגישה',
  unanswered_thread: 'מייל שלא נענה',
  commitment_due_no_task: 'התחייבות במועד בלי משימה',
  meeting_no_followthrough: 'פגישה בלי המשך',
  proposed_commitment_pile: 'התחייבויות מחכות להחלטה',
  priority_neglected: 'עדיפות בלי תנועה',
  unpaid_invoice: 'ממתין לתשלום',
  reply_backlog: 'שיחות מחכות לתשובה',
  calendar_overload: 'עומס או חפיפה ביומן',
  project_gone_quiet: 'פרויקטים בלי תנועה',
  spend_spike_vs_meetings: 'הוצאות גבוהות מהרגיל',
  vat_filing_window: 'חלון דיווח מע״מ',
  project_world_conflict: 'קישור בין עולמות',
  notion_world_disagreement: 'Notion משייך לעולם אחר',
  recurring_self_pattern: 'דפוס חוזר שלך',
  person_need_resurfaced: 'צורך שחזר',
  score_decline: 'ירידה בציון שיחות',
  unclosed_goal_setting: 'יעדים שלא נסגרו',
  relationship_coaching: 'סיכום שבועי',
  harness_detector_review: 'סוג תובנה לא מועיל',
}

export const HARNESS_DIAGNOSTICS_LABELS = {
  title: 'אבחון התובנות',
  subtitle: 'מה ה-harness בדק, מה הוא הציג, ומה עשית עם זה.',
  state: { never_ran: 'עדיין לא רץ', active: 'פעיל', clear: 'נבדק · אין תובנות פתוחות', stale: 'לא התעדכן זמן רב', degraded: 'חלק מהבדיקות נכשלות' },
  runNow: 'הרץ עכשיו',
  running: 'רץ…',
  kinds: 'סוגי תובנות',
  kindColumns: { kind: 'סוג', tier: 'קבוצה', mode: 'מצב', shown: 'הוצגו', acted: 'טופלו', dismissed: 'נדחו', ignored: 'התעלמת', useful: 'מועיל', open: 'פתוחים' },
  tier: { insight: 'תובנה', maintenance: 'תחזוקה' },
  mode: { live: 'מוצג', shadow: 'שקט', off: 'כבוי' },
  suggestShadow: 'מומלץ להעביר למצב שקט',
  statsWindow: 'ב-30 הימים האחרונים',
  runs: 'ריצות אחרונות',
  runColumns: { when: 'מתי', trigger: 'מקור', kind: 'סוג', status: 'סטטוס', duration: 'משך', changes: 'שינויים', problems: 'בעיות' },
  runStatus: { running: 'רץ', ok: 'תקין', partial: 'חלקי', failed: 'נכשל', skipped_locked: 'דולג (ריצה אחרת)' },
  lock: { index: 'אינדקס', reason: 'גלאים' },
  shadow: 'מה הגלאים השקטים היו מציגים (14 יום)',
  shadowEmpty: 'אין כרטיסים שקטים בתקופה הזו.',
  mutes: 'השתקות',
  mutesEmpty: 'אין השתקות.',
  removeMute: 'בטל השתקה',
  back: '← חזרה להגדרות',
  settingsLink: 'אבחון התובנות',
  settingsLinkHint: 'ריצות, סוגי תובנות, מצב שקט והשתקות',
} as const
