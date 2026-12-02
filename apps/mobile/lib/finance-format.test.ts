import { describe, expect, it } from 'vitest'
import {
  categoriesForKind,
  fmtMoney,
  insightPeriod,
  maskAccount,
  monthKey,
  monthLabel,
  savingsRate,
  shiftMonth,
  sourceLabel,
  type FinanceCategory,
} from './finance-format'

describe('finance format', () => {
  it('moves a month key across year boundaries', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12')
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftMonth('2026-11', -13)).toBe('2025-10')
    expect(monthKey(new Date(2026, 10, 30))).toBe('2026-11')
    expect(monthLabel('2026-11')).toBe('נובמבר 2026')
  })

  it('computes the savings rate only when there is income', () => {
    expect(savingsRate({ income: 1000, net: 250 })).toBe(25)
    expect(savingsRate({ income: 1000, net: -100 })).toBe(-10)
    expect(savingsRate({ income: 0, net: -100 })).toBeNull()
    expect(savingsRate(null)).toBeNull()
  })

  it('shows the currency of a transaction', () => {
    expect(fmtMoney(12.4, 'USD').endsWith('$')).toBe(true)
    expect(fmtMoney('12.6').startsWith('13')).toBe(true)
    expect(fmtMoney(5, 'CHF').endsWith('CHF')).toBe(true)
  })

  it('labels the source and masks account numbers', () => {
    expect(sourceLabel('manual')).toContain('ידני')
    expect(sourceLabel('bank_scrape')).toContain('בנק')
    expect(sourceLabel(null)).toContain('CSV')
    expect(maskAccount('123456789')).toBe('•••• 6789')
    expect(maskAccount('123')).toBe('123')
  })

  it('offers internal categories for expenses but not for income', () => {
    const cats: FinanceCategory[] = [
      { id: null, label: 'מזון', color: '#fff', kind: 'expense', builtin: true },
      { id: null, label: 'משכורת', color: '#fff', kind: 'income', builtin: true },
      { id: null, label: 'העברות', color: '#fff', kind: 'internal', builtin: true },
      { id: 'c1', label: 'כלב', color: '#fff', kind: 'expense', builtin: false },
    ]
    expect(categoriesForKind(cats, 'income').map((c) => c.label)).toEqual(['משכורת'])
    expect(categoriesForKind(cats, 'expense').map((c) => c.label)).toEqual(['מזון', 'העברות', 'כלב'])
    expect(categoriesForKind(cats)).toHaveLength(4)
  })

  it('maps the journal "today" window to a week for the insight metrics', () => {
    expect(insightPeriod('today')).toBe('week')
    expect(insightPeriod('quarter')).toBe('quarter')
  })
})
