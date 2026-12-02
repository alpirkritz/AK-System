import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native'
import { Card } from '../Card'
import { EmptyState } from '../EmptyState'
import { KpiCard } from '../KpiCard'
import { SectionHeader } from '../SectionHeader'
import { SimpleBars } from '../SimpleBars'
import { Text } from '../Text'
import {
  fetchCategoryBreakdown,
  fetchCoverage,
  fetchFinanceOverview,
  fetchMonthInsights,
  fetchMonthlyTrend,
  fetchMonthNarrative,
  fetchRecurring,
  type CashflowForecast,
  type CategorySlice,
  type FinanceCoverage,
  type FinanceInsight,
  type FinanceNarrative,
  type FinanceOverview,
  type MonthlyPoint,
  type RecurringItem,
} from '../../lib/data-finance'
import {
  fmtMoney,
  fmtShortDate,
  fmtShortDateTime,
  monthKey,
  monthLabel,
  monthShortLabel,
  savingsRate,
  shiftMonth,
} from '../../lib/finance-format'
import { colors } from '../../lib/theme'
import { fin } from '../SheetForm'

/** Above this share of expense value missing a category, the numbers are flagged as partial (web InsightsTab). */
const COVERAGE_WARN_SHARE = 10
const MAX_VISIBLE_INSIGHTS = 6
const TREND_MONTHS = 6

type MonthData = {
  breakdown: CategorySlice[]
  insights: FinanceInsight[]
  forecast: CashflowForecast | null
  narrative: FinanceNarrative | null
}

type BaseData = {
  trend: MonthlyPoint[]
  recurring: RecurringItem[]
  monthlyFixedTotal: number | null
  overview: FinanceOverview | null
  coverage: FinanceCoverage | null
}

const SEVERITY_COLOR: Record<string, string> = {
  warn: colors.warning,
  opportunity: colors.success,
  info: colors.info,
}

function settled<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === 'fulfilled' ? result.value : null
}

/** "תזרים ותובנות": month navigation, the month's KPIs, category breakdown, recurring charges, insights. */
export function InsightsSection({ token }: { token: string }) {
  const [month, setMonth] = useState(() => monthKey())
  const [base, setBase] = useState<BaseData | null>(null)
  const [data, setData] = useState<MonthData | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [narrativeBusy, setNarrativeBusy] = useState(false)
  const [narrativeError, setNarrativeError] = useState(false)
  const [showAllInsights, setShowAllInsights] = useState(false)
  const requestSeq = useRef(0)
  const baseLoaded = useRef(false)
  const monthRef = useRef(month)
  monthRef.current = month

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      const seq = ++requestSeq.current
      mode === 'refresh' ? setRefreshing(true) : setLoading(true)
      setError(null)
      setNarrativeError(false)
      try {
        const needBase = !baseLoaded.current || mode === 'refresh'
        const [monthResults, baseResults] = await Promise.all([
          Promise.allSettled([
            fetchCategoryBreakdown(token, month),
            fetchMonthInsights(token, month),
            fetchMonthNarrative(token, month),
          ] as const),
          needBase
            ? Promise.allSettled([
                fetchMonthlyTrend(token, 12),
                fetchRecurring(token),
                fetchFinanceOverview(token),
                fetchCoverage(token),
              ] as const)
            : Promise.resolve(null),
        ])
        if (seq !== requestSeq.current) return
        const [breakdownRes, insightsRes, narrativeRes] = monthResults
        const insights = settled(insightsRes)
        setData({
          breakdown: settled(breakdownRes) ?? [],
          insights: insights?.insights ?? [],
          forecast: insights?.forecast ?? null,
          narrative: settled(narrativeRes),
        })
        if (baseResults) {
          const [trendRes, recurringRes, overviewRes, coverageRes] = baseResults
          const recurring = settled(recurringRes)
          setBase({
            trend: settled(trendRes) ?? [],
            recurring: recurring?.items ?? [],
            monthlyFixedTotal: recurring?.monthlyFixedTotal ?? null,
            overview: settled(overviewRes),
            coverage: settled(coverageRes),
          })
          baseLoaded.current = true
          if (trendRes.status === 'rejected') setError('לא הצלחתי לטעון את התזרים')
        }
      } catch (err) {
        if (seq !== requestSeq.current) return
        setError(err instanceof Error ? err.message : 'לא הצלחתי לטעון את התזרים')
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [token, month],
  )

  useEffect(() => {
    setShowAllInsights(false)
    void load()
  }, [load])

  const refreshNarrative = async () => {
    if (narrativeBusy) return
    const forMonth = month
    setNarrativeBusy(true)
    setNarrativeError(false)
    try {
      const next = await fetchMonthNarrative(token, forMonth, { force: true })
      // The reading belongs to the month it was asked for; drop it if the user moved on.
      setData((current) => (current && forMonth === monthRef.current ? { ...current, narrative: next } : current))
    } catch {
      setNarrativeError(true)
    } finally {
      setNarrativeBusy(false)
    }
  }

  const atCurrentMonth = month >= monthKey()
  const point = base?.trend.find((p) => p.month === month) ?? null
  const coverage = base?.coverage ?? null
  const coverageClean = !!coverage && coverage.uncategorizedShare <= COVERAGE_WARN_SHARE && coverage.uncategorizedCount === 0
  const partialData = !!coverage && coverage.uncategorizedShare > COVERAGE_WARN_SHARE
  const rate = coverageClean ? savingsRate(point) : null
  const overview = base?.overview ?? null

  const narrative = data?.narrative ?? null
  const hasNarrative = narrative?.available === true || (narrative?.available == null && !!(narrative?.headline || narrative?.body))

  const trendBars = (base?.trend ?? []).slice(-TREND_MONTHS).map((p) => ({
    label: monthShortLabel(p.month),
    value: p.expense,
    color: p.month === month ? colors.coral : colors.borderStrong,
    valueLabel: Math.round(p.expense / 1000).toLocaleString('he-IL') + 'K',
  }))

  const breakdown = data?.breakdown ?? []
  const insights = data?.insights ?? []
  const visibleInsights = showAllInsights ? insights : insights.slice(0, MAX_VISIBLE_INSIGHTS)
  const recurring = base?.recurring ?? []

  return (
    <ScrollView
      contentContainerStyle={fin.scrollPad}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => void load('refresh')} tintColor={colors.accent} />
      }
    >
      <View style={styles.monthNav}>
        <Pressable
          style={fin.stepBtn}
          onPress={() => setMonth((m) => shiftMonth(m, -1))}
          accessibilityRole="button"
          accessibilityLabel="חודש קודם"
        >
          <Text style={fin.stepText}>›</Text>
        </Pressable>
        <Text style={fin.stepLabel}>{monthLabel(month)}</Text>
        <Pressable
          style={[fin.stepBtn, atCurrentMonth && fin.disabled]}
          onPress={() => setMonth((m) => shiftMonth(m, 1))}
          disabled={atCurrentMonth}
          accessibilityRole="button"
          accessibilityLabel="חודש הבא"
        >
          <Text style={fin.stepText}>‹</Text>
        </Pressable>
      </View>
      {partialData ? <Text style={[fin.warn, styles.centerText]}>מבוסס על נתונים חלקיים</Text> : null}

      {error ? (
        <Text style={fin.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}

      {coverage && coverage.uncategorizedCount > 0 ? (
        <View style={[fin.banner, fin.bannerWarn]}>
          <Text style={fin.warn}>
            ל-{coverage.uncategorizedCount} תנועות אין קטגוריה ({coverage.uncategorizedShare}% מההוצאות). הפילוח חלקי עד
            שיסווגו.
          </Text>
        </View>
      ) : null}

      {loading ? (
        <View style={fin.center}>
          <ActivityIndicator color={colors.accent} size="large" />
        </View>
      ) : (
        <>
          <Card style={styles.card}>
            <SectionHeader title="נרטיב" style={fin.sectionInline} />
            {hasNarrative ? (
              <>
                {narrative?.headline ? <Text style={styles.headline}>{narrative.headline}</Text> : null}
                {narrative?.body ? <Text style={fin.body}>{narrative.body}</Text> : null}
                {narrative?.generatedAt ? (
                  <Text style={fin.muted}>עודכן {fmtShortDateTime(narrative.generatedAt)}</Text>
                ) : null}
                {narrative?.stale ? <Text style={fin.muted}>הנתונים השתנו מאז הניתוח</Text> : null}
              </>
            ) : (
              <Text style={fin.muted}>אין עדיין ניתוח שמור ל{monthLabel(month)}</Text>
            )}
            {narrativeError ? <Text style={fin.error}>לא הצלחתי לעדכן את הניתוח</Text> : null}
            <Pressable
              onPress={() => void refreshNarrative()}
              disabled={narrativeBusy}
              accessibilityRole="button"
              style={[fin.secondaryBtn, styles.narrativeBtn, narrativeBusy && fin.disabled]}
            >
              <Text style={[fin.secondaryBtnText, { color: colors.accent }]}>
                {narrativeBusy ? 'מעדכן…' : hasNarrative ? 'עדכן ניתוח' : 'צור ניתוח'}
              </Text>
            </Pressable>
          </Card>

          <View style={fin.kpiRow}>
            <KpiCard
              value={point ? fmtMoney(point.income) : '—'}
              label="הכנסות"
              sublabel="ללא העברות פנימיות"
              color={colors.success}
            />
            <KpiCard
              value={point ? fmtMoney(point.expense) : '—'}
              label="הוצאות"
              sublabel="ללא העברות וחיובי אשראי"
              color={colors.coral}
            />
          </View>
          <View style={fin.kpiRow}>
            <KpiCard
              value={point ? fmtMoney(point.net) : '—'}
              label="נטו"
              color={point && point.net < 0 ? colors.coral : colors.success}
            />
            <KpiCard
              value={rate !== null ? `${rate}%` : '—'}
              label="שיעור חיסכון"
              sublabel={coverageClean ? undefined : 'זמין אחרי סיווג התנועות'}
              color={colors.text}
            />
          </View>

          {data?.forecast ? (
            <Text style={fin.muted}>
              צפי ל-{monthLabel(data.forecast.month)}: {fmtMoney(data.forecast.total)} ({fmtMoney(data.forecast.fixed)} קבוע +{' '}
              {fmtMoney(data.forecast.variable)} משתנה){data.forecast.confidence === 'low' ? ' · מבוסס על היסטוריה קצרה' : ''}
            </Text>
          ) : null}

          {overview ? (
            <Card style={styles.card}>
              <SectionHeader title="התמונה הכוללת" style={fin.sectionInline} />
              {overview.stale ? <Text style={fin.warn}>יתרה לא עדכנית</Text> : null}
              <Line label="יתרה בבנק" value={fmtMoney(overview.bankTotal, overview.bankCurrency)} />
              <Line
                label="תיק ההשקעות"
                value={fmtMoney(overview.portfolioCostBasis, overview.portfolioCurrency)}
                sub={`${overview.openPositions} פוזיציות פתוחות, לפי עלות`}
              />
              <Line
                label="מסלול"
                value={
                  overview.runwayMonths === null
                    ? '—'
                    : `${overview.runwayMonths.toLocaleString('he-IL', { maximumFractionDigits: 1 })} חודשים`
                }
                sub={
                  overview.avgMonthlyExpense > 0
                    ? `לפי ${fmtMoney(overview.avgMonthlyExpense)} הוצאה חודשית`
                    : 'צריך היסטוריית הוצאות'
                }
              />
              <Line
                label="שיעור חיסכון"
                value={overview.savingsRateInclInvest === null ? '—' : `${Math.round(overview.savingsRateInclInvest)}%`}
                sub={overview.investedThisMonth > 0 ? `מזה ${fmtMoney(overview.investedThisMonth)} להשקעות` : 'כולל העברות לחיסכון'}
              />
            </Card>
          ) : null}

          {trendBars.length > 0 ? (
            <Card style={styles.card}>
              <SectionHeader title="מגמה חודשית" style={fin.sectionInline} />
              <Text style={fin.muted}>הוצאות, {trendBars.length} חודשים אחרונים</Text>
              <SimpleBars data={trendBars} direction="vertical" height={96} />
            </Card>
          ) : null}

          <Card style={styles.card}>
            <SectionHeader title="לפי קטגוריה" style={fin.sectionInline} />
            {breakdown.length === 0 ? (
              <Text style={fin.muted}>אין תנועות בחודש הזה.</Text>
            ) : (
              breakdown.map((item) => <CategoryRow key={item.category} item={item} />)
            )}
          </Card>

          <Card style={styles.card}>
            <SectionHeader title="תובנות" style={fin.sectionInline} />
            {insights.length === 0 ? (
              <Text style={fin.muted}>
                אין תובנות לחודש הזה. צריך היסטוריה של כמה חודשים כדי להשוות ולזהות מה השתנה.
              </Text>
            ) : (
              <>
                {visibleInsights.map((insight, i) => (
                  <View
                    key={insight.id ?? `ins-${i}`}
                    style={[styles.insight, { borderRightColor: SEVERITY_COLOR[insight.severity ?? 'info'] ?? colors.info }]}
                  >
                    {insight.title ? <Text style={fin.bodyStrong}>{insight.title}</Text> : null}
                    {insight.body ? <Text style={fin.body}>{insight.body}</Text> : null}
                  </View>
                ))}
                {insights.length > MAX_VISIBLE_INSIGHTS ? (
                  <Pressable
                    onPress={() => setShowAllInsights((v) => !v)}
                    accessibilityRole="button"
                    style={styles.moreBtn}
                  >
                    <Text style={styles.moreText}>
                      {showAllInsights ? 'הצג פחות' : `הצג עוד ${insights.length - MAX_VISIBLE_INSIGHTS}`}
                    </Text>
                  </Pressable>
                ) : null}
              </>
            )}
          </Card>

          <Card style={styles.card}>
            <SectionHeader title="חיובים קבועים" style={fin.sectionInline} />
            {recurring.length === 0 ? (
              <Text style={fin.muted}>לא זוהו חיובים קבועים. צריך שלושה חיובים דומים לפחות כדי לזהות תבנית.</Text>
            ) : (
              <>
                {base?.monthlyFixedTotal != null ? (
                  <View style={fin.rowBetween}>
                    <Text style={fin.muted}>סך חיובים קבועים בחודש</Text>
                    <Text style={[fin.amount, { color: colors.text }]}>{fmtMoney(base.monthlyFixedTotal)}</Text>
                  </View>
                ) : null}
                {recurring.map((item, i) => (
                  <View key={`${item.label}-${i}`} style={styles.listRow}>
                    <View style={styles.flexText}>
                      <Text style={fin.body} numberOfLines={1}>
                        {item.label}
                      </Text>
                      <Text style={fin.muted}>
                        {item.cadence === 'monthly' ? 'חודשי' : 'לא סדיר'} · {item.occurrences}× · אחרון {fmtShortDate(item.lastDate)}
                        {item.increasedPct != null && item.increasedPct > 0 ? ` · התייקר ${Math.round(item.increasedPct)}%` : ''}
                      </Text>
                    </View>
                    <View style={styles.amountCol}>
                      <Text style={[fin.amount, { color: colors.text }]}>{fmtMoney(item.lastAmount)}</Text>
                      <Text style={fin.muted}>{fmtMoney(item.annualizedCost)} בשנה</Text>
                    </View>
                  </View>
                ))}
              </>
            )}
          </Card>

          <Text style={fin.muted}>העברות פנימיות וחיובי אשראי לא נכללים בסכומים, כדי למנוע כפל ספירה.</Text>
        </>
      )}
    </ScrollView>
  )
}

function Line({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <View style={styles.listRow}>
      <View style={styles.flexText}>
        <Text style={fin.body}>{label}</Text>
        {sub ? <Text style={fin.muted}>{sub}</Text> : null}
      </View>
      <Text style={[fin.amount, { color: colors.text }]}>{value}</Text>
    </View>
  )
}

function CategoryRow({ item }: { item: CategorySlice }) {
  // `share` arrives as a percent (0–100).
  const share = Math.max(0, Math.min(1, item.share / 100))
  const delta =
    item.trailingAvg <= 0
      ? 'חדש'
      : item.deltaPct == null || Math.abs(item.deltaPct) < 5
        ? 'כרגיל'
        : `${item.deltaPct > 0 ? '▲' : '▼'} ${Math.abs(Math.round(item.deltaPct))}%`
  const deltaColor =
    item.trailingAvg > 0 && item.deltaPct != null && Math.abs(item.deltaPct) >= 5
      ? item.deltaPct > 0
        ? colors.coral
        : colors.success
      : colors.textFaint
  return (
    <View style={styles.categoryRow}>
      <View style={fin.rowBetween}>
        <Text style={[fin.body, styles.flexText]} numberOfLines={1}>
          {item.category}
        </Text>
        <Text style={[styles.delta, { color: deltaColor }]}>{delta}</Text>
        <Text style={[fin.amount, { color: colors.text }]}>{fmtMoney(item.total)}</Text>
      </View>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${Math.round(share * 100)}%` }]} />
      </View>
      <Text style={fin.muted}>
        {item.count} תנועות · {Math.round(share * 100)}%
        {item.trailingAvg > 0 ? ` · ממוצע 3 חודשים: ${fmtMoney(item.trailingAvg)}` : ''}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  monthNav: { flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'center', gap: 12 },
  centerText: { textAlign: 'center' },
  card: { gap: 8 },
  flexText: { flex: 1 },
  headline: { color: colors.text, fontSize: 17, fontWeight: '700', textAlign: 'right', writingDirection: 'rtl' },
  narrativeBtn: { alignSelf: 'flex-end', marginTop: 4 },
  listRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  amountCol: { alignItems: 'flex-start', gap: 2 },
  categoryRow: { gap: 4, paddingVertical: 6 },
  delta: { fontSize: 11, writingDirection: 'rtl' },
  track: { height: 8, borderRadius: 4, backgroundColor: colors.surfaceHover, overflow: 'hidden', flexDirection: 'row-reverse' },
  fill: { height: '100%', borderRadius: 4, backgroundColor: colors.coral },
  insight: { borderRightWidth: 3, paddingRight: 10, gap: 2, paddingVertical: 2 },
  moreBtn: { minHeight: 44, justifyContent: 'center' },
  moreText: { color: colors.accent, fontSize: 13, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl' },
})
