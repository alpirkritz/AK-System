import { describe, expect, it } from 'vitest'
import {
  applyInvoiceOcr,
  applyVatCategory,
  computeVatBreakdown,
  emptyVatForm,
  entryBreakdown,
  invoiceMimeType,
  periodFromDate,
  vatFormFromEntry,
  vatPayload,
  type VatEntryRow,
} from './vat'

const NOW = new Date(2026, 10, 30)

describe('vat helpers', () => {
  it('derives the bimonthly period from the invoice date', () => {
    expect(periodFromDate('2026-01-15')).toEqual({ year: 2026, period: 1 })
    expect(periodFromDate('2026-12-31')).toEqual({ year: 2026, period: 6 })
    expect(periodFromDate('garbage', NOW)).toEqual({ year: 2026, period: 6 })
  })

  it('splits an income and a partially deductible expense', () => {
    const income = computeVatBreakdown('income', 118, 1, false)
    expect(income.incomeExclVat).toBeCloseTo(100)
    expect(income.vatFromIncome).toBeCloseTo(18)
    const expense = computeVatBreakdown('expense', 236, 0.5, false)
    expect(expense.computedExpense).toBeCloseTo(118)
    expect(expense.vatFromExpenses).toBeCloseTo(18)
    expect(computeVatBreakdown('expense', 200, 1, true).vatFromExpenses).toBe(0)
  })

  it('reads a stored row', () => {
    const row = { amount: '118', deductionPercent: null, isVatExempt: 0, entryType: 'expense' } as VatEntryRow
    const b = entryBreakdown(row)
    expect(b.deduction).toBe(1)
    expect(b.vatFromExpenses).toBeCloseTo(18)
  })

  it('category choice drives type, deduction and exemption', () => {
    const form = applyVatCategory(emptyVatForm(NOW), 'taxes')
    expect(form.isVatExempt).toBe(true)
    expect(form.deductionPercent).toBe('0.67')
    expect(applyVatCategory(form, 'income').entryType).toBe('income')
    expect(applyVatCategory(form, 'nope')).toBe(form)
  })

  it('folds an OCR answer into the form and reports what it filled', () => {
    const { form, touched } = applyInvoiceOcr(emptyVatForm(NOW), {
      amount: 59.9,
      date: '2026-11-02',
      invoiceNumber: '1002',
      description: 'סלקום',
      suggestedCategory: 'תקשורת',
      isVatExempt: false,
    })
    expect(form.amount).toBe('59.9')
    expect(form.categoryId).toBe('communication')
    expect(form.deductionPercent).toBe('0.67')
    expect(touched).toEqual(['amount', 'date', 'invoiceNumber', 'description', 'category'])
    expect(applyInvoiceOcr(form, null).touched).toEqual([])
  })

  it('builds the create/update payload and rejects incomplete forms', () => {
    const base = { ...emptyVatForm(NOW), description: ' קפה ', amount: '12,5' }
    const res = vatPayload(base)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.payload).toMatchObject({ taxCode: '2', category: 'קניות - עלות המכירות', amount: 12.5, description: 'קפה', date: '2026-11-30' })
      expect('invoiceNumber' in res.payload).toBe(false)
      expect('dollarRate' in res.payload).toBe(false)
    }
    expect(vatPayload({ ...base, amount: '0' }).ok).toBe(false)
    expect(vatPayload({ ...base, description: '  ' }).ok).toBe(false)
    expect(vatPayload({ ...base, date: '30/11/2026' }).ok).toBe(false)
  })

  it('maps an edited entry back to its category', () => {
    const form = vatFormFromEntry({
      id: 've1', year: 2026, period: 6, taxCode: '12', category: 'רכב דלק ותיקונים', entryType: 'expense',
      date: '2026-11-01', invoiceNumber: null, description: 'דלק', amount: '200', isVatExempt: 0,
      deductionPercent: '0.67', dollarRate: null, invoiceFileUrl: null,
    })
    expect(form.categoryId).toBe('vehicle')
    expect(form.deductionPercent).toBe('0.67')
  })

  it('accepts only PDF / JPEG / PNG invoices', () => {
    expect(invoiceMimeType('a.PDF', null)).toBe('application/pdf')
    expect(invoiceMimeType('photo', 'image/jpeg')).toBe('image/jpeg')
    expect(invoiceMimeType('x.png', 'application/octet-stream')).toBe('image/png')
    expect(invoiceMimeType('x.heic', 'image/heic')).toBeNull()
  })
})
