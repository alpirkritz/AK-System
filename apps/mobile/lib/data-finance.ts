/**
 * Finance / VAT tRPC wrappers added for mobile ↔ web parity. The older finance helpers stay in
 * lib/data.ts; shapes here are hand-written from packages/api/src/routers/{finance,vat}.ts.
 */
import { createTrpcClient } from './trpc'
import type { FinanceCategory, JournalPeriod } from './finance-format'
import type { VatEntryRow, VatPayload } from './vat'

// ─── VAT ─────────────────────────────────────────────────────────────────────

export type VatPeriodSummary = {
  entryCount: number
  totalIncomeInclVat: number
  totalIncomeExclVat: number
  totalVatExemptIncome: number
  totalVatFromIncome: number
  totalComputedExpense: number
  totalExpenseExclVat: number
  totalVatExemptExpense: number
  totalVatFromExpenses: number
  totalExpenseForAnnual: number
  vatToPay: number
}

export type VatAnnualGroup = {
  taxCode: string
  entries: VatEntryRow[]
  totalIncomeInclVat: number
  totalIncomeExclVat: number
  totalVatFromIncome: number
  totalComputedExpense: number
  totalExpenseExclVat: number
  totalVatExemptExpense: number
  totalVatFromExpenses: number
  totalExpenseForAnnual: number
}

export type VatAnnualSummary = {
  groups: VatAnnualGroup[]
  grandTotalIncomeInclVat: number
  grandTotalExpenseForAnnual: number
  grandTotalVatFromIncome: number
  grandTotalVatFromExpenses: number
  grandVatToPay: number
}

export async function fetchVatEntries(token: string, year: number, period: number): Promise<VatEntryRow[]> {
  const client = createTrpcClient(token)
  return ((await client.vat.list.query({ year, period })) ?? []) as VatEntryRow[]
}

export async function fetchVatSummary(token: string, year: number, period: number): Promise<VatPeriodSummary> {
  const client = createTrpcClient(token)
  return (await client.vat.periodSummary.query({ year, period })) as VatPeriodSummary
}

export async function fetchVatAnnualSummary(token: string, year: number): Promise<VatAnnualSummary> {
  const client = createTrpcClient(token)
  return (await client.vat.annualSummary.query({ year })) as VatAnnualSummary
}

export async function updateVatEntry(token: string, id: string, payload: VatPayload): Promise<void> {
  const client = createTrpcClient(token)
  await client.vat.update.mutate({
    id,
    ...payload,
    // `update` treats a missing key as "leave as is", so clearing a field needs an explicit null.
    invoiceNumber: payload.invoiceNumber ?? null,
    dollarRate: payload.dollarRate ?? null,
  })
}

export async function deleteVatEntry(token: string, id: string): Promise<void> {
  const client = createTrpcClient(token)
  await client.vat.delete.mutate({ id })
}

// ─── Transactions ────────────────────────────────────────────────────────────

export type FinanceTransaction = {
  id: string
  description?: string | null
  amount?: string | number | null
  currency?: string | null
  direction?: string | null
  category?: string | null
  source?: string | null
  transactionDate?: string | null
}

export async function fetchTransactions(
  token: string,
  input: { direction?: 'income' | 'expense'; limit?: number } = {},
): Promise<FinanceTransaction[]> {
  const client = createTrpcClient(token)
  const res = (await client.finance.listTransactions.query({
    limit: input.limit ?? 150,
    ...(input.direction ? { direction: input.direction } : {}),
  })) as FinanceTransaction[] | { items?: FinanceTransaction[] }
  return Array.isArray(res) ? res : (res.items ?? [])
}

export async function createTransaction(
  token: string,
  input: {
    amount: number
    currency: string
    direction: 'income' | 'expense'
    category: string
    description: string
    transactionDate: string
  },
): Promise<FinanceTransaction> {
  const client = createTrpcClient(token)
  return (await client.finance.createTransaction.mutate(input)) as FinanceTransaction
}

export async function deleteTransaction(token: string, id: string): Promise<void> {
  const client = createTrpcClient(token)
  await client.finance.deleteTransaction.mutate({ id })
}

export async function fetchFinanceCategories(token: string): Promise<FinanceCategory[]> {
  const client = createTrpcClient(token)
  const res = (await client.finance.listCategories.query()) as { categories?: FinanceCategory[] }
  return res.categories ?? []
}

// ─── Cash-flow analytics ─────────────────────────────────────────────────────

export type MonthlyPoint = { month: string; income: number; expense: number; net: number }

export type CategorySlice = {
  category: string
  total: number
  count: number
  share: number
  trailingAvg: number
  deltaAbs: number
  deltaPct: number | null
}

export type RecurringItem = {
  label: string
  category: string | null
  occurrences: number
  avgAmount: number
  lastAmount: number
  lastDate: string
  cadence: 'monthly' | 'irregular'
  annualizedCost: number
  increasedPct: number | null
}

export type FinanceOverview = {
  bankTotal: number
  bankCurrency: string
  portfolioCostBasis: number
  portfolioCurrency: string
  openPositions: number
  netWorth: number | null
  runwayMonths: number | null
  avgMonthlyExpense: number
  savingsRateInclInvest: number | null
  investedThisMonth: number
  fxExposure: number | null
  asOf: string | null
  stale: boolean
}

export type FinanceCoverage = {
  uncategorizedCount: number
  uncategorizedShare: number
  totalTransactions: number
}

export type FinanceInsight = {
  id?: string
  severity?: 'info' | 'warn' | 'opportunity'
  title?: string
  body?: string
  amount?: number | null
  category?: string | null
}

export type CashflowForecast = {
  month: string
  total: number
  fixed: number
  variable: number
  confidence: 'high' | 'medium' | 'low'
}

export type FinanceNarrative = {
  available?: boolean
  headline?: string | null
  body?: string | null
  generatedAt?: string | null
  stale?: boolean
}

export async function fetchMonthlyTrend(token: string, months: 3 | 6 | 12 | 24 = 6): Promise<MonthlyPoint[]> {
  const client = createTrpcClient(token)
  const res = (await client.finance.analytics.monthlyTrend.query({ months })) as { months?: MonthlyPoint[] }
  return res.months ?? []
}

export async function fetchCategoryBreakdown(token: string, month: string): Promise<CategorySlice[]> {
  const client = createTrpcClient(token)
  const res = (await client.finance.analytics.categoryBreakdown.query({ month, direction: 'expense' })) as
    | { total?: number; items?: CategorySlice[] }
    | null
  return Array.isArray(res?.items) ? res.items : []
}

export async function fetchRecurring(
  token: string,
): Promise<{ items: RecurringItem[]; monthlyFixedTotal: number | null }> {
  const client = createTrpcClient(token)
  const res = (await client.finance.analytics.recurring.query({ minOccurrences: 3, lookbackMonths: 12 })) as
    | { items?: RecurringItem[]; monthlyFixedTotal?: number }
    | null
  return {
    items: Array.isArray(res?.items) ? res.items : [],
    monthlyFixedTotal: typeof res?.monthlyFixedTotal === 'number' ? res.monthlyFixedTotal : null,
  }
}

export async function fetchFinanceOverview(token: string): Promise<FinanceOverview> {
  const client = createTrpcClient(token)
  return (await client.finance.analytics.overview.query()) as FinanceOverview
}

export async function fetchCoverage(token: string): Promise<FinanceCoverage> {
  const client = createTrpcClient(token)
  return (await client.finance.analytics.coverage.query()) as FinanceCoverage
}

export async function fetchMonthInsights(
  token: string,
  month: string,
): Promise<{ insights: FinanceInsight[]; forecast: CashflowForecast | null }> {
  const client = createTrpcClient(token)
  const res = (await client.finance.analytics.insights.query({ month })) as {
    insights?: FinanceInsight[]
    forecast?: CashflowForecast | null
  }
  return { insights: Array.isArray(res.insights) ? res.insights : [], forecast: res.forecast ?? null }
}

/** Last saved reading for the month; `force` is the only path that calls the model. */
export async function fetchMonthNarrative(
  token: string,
  month: string,
  options: { force?: boolean } = {},
): Promise<FinanceNarrative> {
  const client = createTrpcClient(token)
  return (await client.finance.analytics.narrative.query({
    scope: 'cashflow',
    month,
    force: options.force ?? false,
  })) as FinanceNarrative
}

// ─── Trading journal ─────────────────────────────────────────────────────────

export type JournalTrade = {
  id: string
  tradeDate: string
  symbol: string
  direction: string
  quantity: number
  price: number
  currency: string | null
  realizedPnl: number | null
}

export type TradingJournal = {
  period: string
  tradesCount: number
  buysNotional: number
  sellsNotional: number
  realizedPnl: number
  trades: JournalTrade[]
  lastSync: { at: string | null; status: string | null } | null
}

export type TradingMetrics = {
  winRate: number | null
  profitFactor: number | null
  expectancy: number | null
  maxDrawdownRealized: number
  matchedSellsCount: number
}

export type SymbolRanking = {
  winners: { symbol: string; realizedPnl: number }[]
  losers: { symbol: string; realizedPnl: number }[]
}

export async function fetchJournal(token: string, period: JournalPeriod): Promise<TradingJournal> {
  const client = createTrpcClient(token)
  return (await client.finance.getTradingJournal.query({ period })) as TradingJournal
}

export async function fetchSymbolRanking(token: string, period: JournalPeriod): Promise<SymbolRanking> {
  const client = createTrpcClient(token)
  const res = (await client.finance.getSymbolRanking.query({ period, limit: 5 })) as Partial<SymbolRanking>
  return { winners: res.winners ?? [], losers: res.losers ?? [] }
}

export async function fetchTradingMetrics(
  token: string,
  period: 'week' | 'month' | 'quarter' | 'all',
): Promise<TradingMetrics | null> {
  const client = createTrpcClient(token)
  const res = (await client.finance.analytics.tradingInsights.query({ period })) as { metrics?: TradingMetrics }
  return res.metrics ?? null
}

export async function syncIbkrEmails(token: string): Promise<{ inserted: number; skipped: number; total: number }> {
  const client = createTrpcClient(token)
  const res = (await client.finance.syncIBKREmails.mutate({ maxEmails: 100 })) as {
    inserted?: number
    skipped?: number
    total?: number
  }
  return { inserted: res.inserted ?? 0, skipped: res.skipped ?? 0, total: res.total ?? 0 }
}

// ─── Bank connections (read / sync / OTP only — never credentials) ───────────

export type BankConnectionAccount = {
  id: string
  accountNumber: string
  accountType: string
  balance: string | number | null
  balanceCurrency?: string | null
}

export type BankConnection = {
  id: string
  provider: string
  displayName: string
  status: string
  lastSyncAt: string | null
  lastError: string | null
  accounts: BankConnectionAccount[]
}

export async function fetchBankConnections(token: string): Promise<BankConnection[]> {
  const client = createTrpcClient(token)
  return ((await client.finance.bankConnections.list.query()) ?? []) as BankConnection[]
}

export async function syncBankConnection(
  token: string,
  id: string,
): Promise<{ success: boolean; accountsSynced?: number; transactionsInserted?: number; error?: string | null }> {
  const client = createTrpcClient(token)
  return (await client.finance.bankConnections.sync.mutate({ id })) as {
    success: boolean
    accountsSynced?: number
    transactionsInserted?: number
    error?: string | null
  }
}

export async function submitBankOtp(token: string, id: string, code: string): Promise<void> {
  const client = createTrpcClient(token)
  await client.finance.bankConnections.submitOtp.mutate({ id, code })
}
