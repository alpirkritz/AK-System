/**
 * VAT constants + pure helpers, mirroring packages/types/src/vat.ts. Duplicated rather than
 * imported so Metro never has to resolve a workspace package (same precedent as lib/theme.ts).
 * Keep in sync with packages/types/src/vat.ts.
 */

export const VAT_RATE = 0.18

export type VatCategoryDef = {
  id: string
  taxCode: string
  label: string
  defaultDeductionPercent: number
  vatApplicable: boolean
  entryType: 'income' | 'expense'
}

export const VAT_CATEGORIES: VatCategoryDef[] = [
  { id: 'income', taxCode: '1', label: 'הכנסות', defaultDeductionPercent: 1, vatApplicable: true, entryType: 'income' },
  { id: 'cogs', taxCode: '2', label: 'קניות - עלות המכירות', defaultDeductionPercent: 1, vatApplicable: true, entryType: 'expense' },
  { id: 'maintenance', taxCode: '8', label: 'אחזקה תיקונים שוטפים (חשמל, מים)', defaultDeductionPercent: 0.25, vatApplicable: true, entryType: 'expense' },
  { id: 'office', taxCode: '9', label: 'משרדיות (דואר, טלפון)', defaultDeductionPercent: 0.67, vatApplicable: true, entryType: 'expense' },
  { id: 'accounting', taxCode: '10', label: 'הנהלת חשבונות', defaultDeductionPercent: 1, vatApplicable: true, entryType: 'expense' },
  { id: 'travel', taxCode: '12', label: 'נסיעה אשל חניה', defaultDeductionPercent: 1, vatApplicable: true, entryType: 'expense' },
  { id: 'vehicle', taxCode: '12', label: 'רכב דלק ותיקונים', defaultDeductionPercent: 0.67, vatApplicable: true, entryType: 'expense' },
  { id: 'taxes', taxCode: '13', label: 'מיסים (ארנונה)', defaultDeductionPercent: 0.67, vatApplicable: false, entryType: 'expense' },
  { id: 'communication', taxCode: '9', label: 'תקשורת', defaultDeductionPercent: 0.67, vatApplicable: true, entryType: 'expense' },
  { id: 'coffee', taxCode: '2', label: 'קפה', defaultDeductionPercent: 0.67, vatApplicable: true, entryType: 'expense' },
  { id: 'parking', taxCode: '12', label: 'חניה ותחבצ', defaultDeductionPercent: 1, vatApplicable: true, entryType: 'expense' },
  { id: 'consulting', taxCode: '2', label: 'יעוץ', defaultDeductionPercent: 1, vatApplicable: true, entryType: 'expense' },
]

export const BIMONTHLY_PERIODS = [
  { index: 1, label: 'ינו-פבר' },
  { index: 2, label: 'מרץ-אפר' },
  { index: 3, label: 'מאי-יוני' },
  { index: 4, label: 'יולי-אוג' },
  { index: 5, label: 'ספט-אוק' },
  { index: 6, label: 'נוב-דצמ' },
] as const

/** Labels of the annual-summary groups (web VatTab `taxCodeLabels`). */
export const TAX_CODE_LABELS: Record<string, string> = {
  '1': 'הכנסות',
  '2': 'קניות / עלות המכירות',
  '8': 'אחזקה תיקונים שוטפים',
  '9': 'משרדיות',
  '10': 'הנהלת חשבונות',
  '12': 'נסיעה אשל / רכב',
  '13': 'מיסים',
}

export const DEDUCTION_OPTIONS = [1, 0.67, 0.5, 0.25, 0] as const

export function getCurrentPeriod(now = new Date()): { year: number; period: number } {
  return { year: now.getFullYear(), period: Math.ceil((now.getMonth() + 1) / 2) }
}

/** Calendar year + bimonthly VAT period of an ISO date (YYYY-MM-DD); current period when unreadable. */
export function periodFromDate(date: string, now = new Date()): { year: number; period: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date.trim())
  if (m) {
    const month = Number(m[2])
    if (month >= 1 && month <= 12) return { year: Number(m[1]), period: Math.ceil(month / 2) }
  }
  return getCurrentPeriod(now)
}

export function isIsoDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!m) return false
  const month = Number(m[2])
  const day = Number(m[3])
  return month >= 1 && month <= 12 && day >= 1 && day <= 31
}

export type VatBreakdown = {
  incomeInclVat: number
  incomeExclVat: number
  vatExemptIncome: number
  vatFromIncome: number
  rawExpense: number
  computedExpense: number
  expenseExclVat: number
  vatExemptExpense: number
  vatFromExpenses: number
  totalExpenseForAnnual: number
}

export function computeVatBreakdown(
  entryType: 'income' | 'expense',
  amount: number,
  deductionPercent: number,
  isVatExempt: boolean,
): VatBreakdown {
  const result: VatBreakdown = {
    incomeInclVat: 0,
    incomeExclVat: 0,
    vatExemptIncome: 0,
    vatFromIncome: 0,
    rawExpense: 0,
    computedExpense: 0,
    expenseExclVat: 0,
    vatExemptExpense: 0,
    vatFromExpenses: 0,
    totalExpenseForAnnual: 0,
  }
  if (entryType === 'income') {
    if (isVatExempt) {
      result.vatExemptIncome = amount
    } else {
      result.incomeInclVat = amount
      result.incomeExclVat = amount / (1 + VAT_RATE)
      result.vatFromIncome = amount - result.incomeExclVat
    }
  } else {
    result.rawExpense = amount
    if (isVatExempt) {
      result.vatExemptExpense = amount
      result.totalExpenseForAnnual = amount
    } else {
      result.computedExpense = amount * deductionPercent
      result.expenseExclVat = result.computedExpense / (1 + VAT_RATE)
      result.vatFromExpenses = result.computedExpense - result.expenseExclVat
      result.totalExpenseForAnnual = result.expenseExclVat
    }
  }
  return result
}

/** A stored `vat_entries` row as tRPC returns it. */
export type VatEntryRow = {
  id: string
  year: number
  period: number
  taxCode: string
  category: string
  entryType: string
  date: string
  invoiceNumber: string | null
  description: string
  amount: string
  isVatExempt: number | boolean
  deductionPercent: string | null
  dollarRate: string | null
  invoiceFileUrl: string | null
}

export function entryBreakdown(entry: VatEntryRow): VatBreakdown & { exempt: boolean; deduction: number; amount: number } {
  const amount = parseFloat(entry.amount) || 0
  const deduction = entry.deductionPercent != null ? parseFloat(entry.deductionPercent) : 1
  const exempt = entry.isVatExempt === 1 || entry.isVatExempt === true
  const safeDeduction = Number.isFinite(deduction) ? deduction : 1
  return {
    ...computeVatBreakdown(entry.entryType === 'income' ? 'income' : 'expense', amount, safeDeduction, exempt),
    exempt,
    deduction: safeDeduction,
    amount,
  }
}

export type VatFormState = {
  entryType: 'income' | 'expense'
  categoryId: string
  date: string
  invoiceNumber: string
  description: string
  amount: string
  isVatExempt: boolean
  deductionPercent: string
  dollarRate: string
}

export function emptyVatForm(now = new Date()): VatFormState {
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    entryType: 'expense',
    categoryId: 'cogs',
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    invoiceNumber: '',
    description: '',
    amount: '',
    isVatExempt: false,
    deductionPercent: '1',
    dollarRate: '',
  }
}

export function vatFormFromEntry(entry: VatEntryRow): VatFormState {
  const cat =
    VAT_CATEGORIES.find((c) => c.label === entry.category && c.taxCode === entry.taxCode) ??
    VAT_CATEGORIES.find((c) => c.label === entry.category) ??
    VAT_CATEGORIES[0]
  return {
    entryType: entry.entryType === 'income' ? 'income' : 'expense',
    categoryId: cat.id,
    date: entry.date.slice(0, 10),
    invoiceNumber: entry.invoiceNumber ?? '',
    description: entry.description,
    amount: entry.amount,
    isVatExempt: entry.isVatExempt === 1 || entry.isVatExempt === true,
    deductionPercent: entry.deductionPercent ?? '1',
    dollarRate: entry.dollarRate ?? '',
  }
}

/** Picking a category also resets entry type, deduction and the exempt flag (web `handleCategoryChange`). */
export function applyVatCategory(form: VatFormState, categoryId: string): VatFormState {
  const cat = VAT_CATEGORIES.find((c) => c.id === categoryId)
  if (!cat) return form
  return {
    ...form,
    categoryId,
    entryType: cat.entryType,
    deductionPercent: String(cat.defaultDeductionPercent),
    isVatExempt: !cat.vatApplicable,
  }
}

export type InvoiceOcrResult = {
  amount?: number | null
  date?: string | null
  invoiceNumber?: string | null
  description?: string | null
  suggestedCategory?: string | null
  isVatExempt?: boolean
}

/** Folds an OCR answer into the form; returns the names of the fields the OCR filled (the "AI" badges). */
export function applyInvoiceOcr(
  form: VatFormState,
  result: InvoiceOcrResult | null | undefined,
): { form: VatFormState; touched: string[] } {
  if (!result) return { form, touched: [] }
  let next = { ...form }
  const touched: string[] = []
  if (typeof result.amount === 'number' && Number.isFinite(result.amount)) {
    next.amount = String(result.amount)
    touched.push('amount')
  }
  if (result.date && isIsoDate(result.date.slice(0, 10))) {
    next.date = result.date.slice(0, 10)
    touched.push('date')
  }
  if (result.invoiceNumber) {
    next.invoiceNumber = String(result.invoiceNumber)
    touched.push('invoiceNumber')
  }
  if (result.description) {
    next.description = result.description
    touched.push('description')
  }
  if (result.suggestedCategory) {
    const match = VAT_CATEGORIES.find((c) => c.label === result.suggestedCategory)
    if (match) {
      next = applyVatCategory(next, match.id)
      touched.push('category')
    }
  }
  if (result.isVatExempt) {
    next.isVatExempt = true
    touched.push('isVatExempt')
  }
  return { form: next, touched }
}

export function parseDecimal(raw: string): number {
  // "1,234.50" has a thousands separator; "12,5" uses the comma as the decimal point.
  const text = raw.trim()
  const normalized = text.includes('.') ? text.replace(/,/g, '') : text.replace(',', '.')
  const n = parseFloat(normalized)
  return Number.isFinite(n) ? n : 0
}

export type VatPayload = {
  taxCode: string
  category: string
  entryType: 'income' | 'expense'
  date: string
  invoiceNumber?: string
  description: string
  amount: number
  isVatExempt: boolean
  deductionPercent: number
  dollarRate?: number
}

/** The shared part of `vat.create` / `vat.update` input, or the Hebrew reason the form can't be saved. */
export function vatPayload(form: VatFormState): { ok: true; payload: VatPayload } | { ok: false; error: string } {
  const cat = VAT_CATEGORIES.find((c) => c.id === form.categoryId)
  if (!cat) return { ok: false, error: 'יש לבחור קטגוריה' }
  const amount = parseDecimal(form.amount)
  if (!(amount > 0)) return { ok: false, error: 'יש להזין סכום גדול מאפס' }
  const description = form.description.trim()
  if (!description) return { ok: false, error: 'יש להזין פרטים' }
  if (!isIsoDate(form.date)) return { ok: false, error: 'תאריך בפורמט YYYY-MM-DD' }
  const deduction = Math.min(1, Math.max(0, parseDecimal(form.deductionPercent)))
  const dollarRate = parseDecimal(form.dollarRate)
  return {
    ok: true,
    payload: {
      taxCode: cat.taxCode,
      category: cat.label,
      entryType: form.entryType,
      date: form.date.trim(),
      ...(form.invoiceNumber.trim() ? { invoiceNumber: form.invoiceNumber.trim() } : {}),
      description,
      amount,
      isVatExempt: form.isVatExempt,
      deductionPercent: deduction,
      ...(dollarRate > 0 ? { dollarRate } : {}),
    },
  }
}

export type InvoiceMime = 'application/pdf' | 'image/jpeg' | 'image/png'

/** The mime `vat.parseInvoice` accepts for a picked file, or null when it is neither a PDF, JPEG nor PNG. */
export function invoiceMimeType(name: string | null | undefined, mimeType: string | null | undefined): InvoiceMime | null {
  const mime = (mimeType ?? '').toLowerCase()
  const lower = (name ?? '').toLowerCase()
  if (mime === 'application/pdf' || lower.endsWith('.pdf')) return 'application/pdf'
  if (mime === 'image/jpeg' || mime === 'image/jpg' || lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (mime === 'image/png' || lower.endsWith('.png')) return 'image/png'
  return null
}

export function fmtPct(n: number): string {
  return `${Math.round(n * 100)}%`
}
