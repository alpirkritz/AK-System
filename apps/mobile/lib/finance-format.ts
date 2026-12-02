/** Pure formatting / shaping helpers for the finance screen. */

const HE_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר']

export function asNum(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  const n = parseFloat(String(v ?? ''))
  return Number.isFinite(n) ? n : fallback
}

const CURRENCY_SYMBOL: Record<string, string> = { ILS: '₪', USD: '$', EUR: '€', GBP: '£' }

/** Whole-unit amount with the currency symbol after it (`1,234 ₪`); unknown currencies show their code. */
export function fmtMoney(v: unknown, currency: string | null | undefined = 'ILS'): string {
  const code = (currency ?? 'ILS').toUpperCase()
  return `${Math.round(asNum(v)).toLocaleString('he-IL')} ${CURRENCY_SYMBOL[code] ?? code}`
}

/** Two-decimal amount for VAT rows, where agorot matter. */
export function fmtMoneyExact(v: unknown): string {
  return `${asNum(v).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₪`
}

export function monthKey(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** `YYYY-MM` moved by `delta` months. */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number)
  const total = y * 12 + (m - 1) + delta
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`
}

export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return `${HE_MONTHS[m - 1] ?? month} ${y}`
}

export function monthShortLabel(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return `${String(m).padStart(2, '0')}/${String(y).slice(2)}`
}

/** Net as a percent of income; null when there is no income to measure against. */
export function savingsRate(point: { income: number; net: number } | null | undefined): number | null {
  if (!point || !(point.income > 0)) return null
  return Math.round((point.net / point.income) * 100)
}

/** Web cash-flow table's "מקור" pill. */
export function sourceLabel(source: string | null | undefined): string {
  if (source === 'manual') return '✏️ ידני'
  if (source === 'bank_scrape') return '🏦 בנק'
  return '📄 CSV'
}

export type FinanceCategory = {
  id: string | null
  label: string
  color: string
  kind: string
  builtin: boolean
}

/** Categories offered for one direction, like the web CategorySelect: expenses also get the internal ones. */
export function categoriesForKind(
  categories: readonly FinanceCategory[],
  kind?: 'income' | 'expense' | null,
): FinanceCategory[] {
  if (!kind) return [...categories]
  return categories.filter((c) => (kind === 'income' ? c.kind === 'income' : c.kind === 'expense' || c.kind === 'internal'))
}

/** Fallback when `finance.listCategories` cannot be reached (mirrors the built-in cash-flow categories). */
export const FALLBACK_CATEGORY_LABELS = [
  'מזון',
  'אוכל בחוץ',
  'רכב',
  'ביגוד',
  'בריאות',
  'חשבונות',
  'מנויים',
  'שכירות',
  'משכורת',
  'הכנסה אחרת',
  'העברות',
  'כרטיס אשראי',
  'חיסכון והשקעות',
  'אחר',
]

export function fmtShortDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
}

export function fmtShortDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Mask an account number down to its last four characters. */
export function maskAccount(accountNumber: string | null | undefined): string {
  const value = accountNumber ?? ''
  return value.length <= 4 ? value : `•••• ${value.slice(-4)}`
}

export const BANK_STATUS_META: Record<string, { label: string; tone: 'ok' | 'muted' | 'bad' | 'warn' }> = {
  connected: { label: 'מחובר', tone: 'ok' },
  pending: { label: 'ממתין לסנכרון', tone: 'muted' },
  error: { label: 'שגיאה', tone: 'bad' },
  disabled: { label: 'מושבת', tone: 'muted' },
  awaiting_otp: { label: 'ממתין לקוד אימות', tone: 'warn' },
  awaiting_captcha: { label: 'נדרש אימות אבטחה', tone: 'warn' },
}

export const JOURNAL_PERIODS = [
  { key: 'today', label: 'היום' },
  { key: 'week', label: 'השבוע' },
  { key: 'month', label: 'החודש' },
  { key: 'quarter', label: 'הרבעון' },
  { key: 'all', label: 'הכל' },
] as const

export type JournalPeriod = (typeof JOURNAL_PERIODS)[number]['key']

/** `finance.analytics.tradingInsights` has no "today" window; the web falls back to the last week. */
export function insightPeriod(period: JournalPeriod): 'week' | 'month' | 'quarter' | 'all' {
  return period === 'today' ? 'week' : period
}
