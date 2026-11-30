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
