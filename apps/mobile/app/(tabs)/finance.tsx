import { useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native'
import { Text } from '../../components/Text'
import { Card } from '../../components/Card'
import { EmptyState } from '../../components/EmptyState'
import { KpiCard } from '../../components/KpiCard'
import { ListRow } from '../../components/ListRow'
import { SectionHeader } from '../../components/SectionHeader'
import { SegmentControl, type SegmentItem } from '../../components/SegmentControl'
import { SimpleBars } from '../../components/SimpleBars'
import { AccountsSection } from '../../components/finance/AccountsSection'
import { InsightsSection } from '../../components/finance/InsightsSection'
import { TradingSection } from '../../components/finance/TradingSection'
import { TransactionsSection } from '../../components/finance/TransactionsSection'
import { VatSection } from '../../components/finance/VatSection'
import { useAuth } from '../../lib/auth'
import { fetchFinanceSummary } from '../../lib/data'
import { asNum, fmtMoney } from '../../lib/finance-format'
import { colors } from '../../lib/theme'

type SegmentKey = 'summary' | 'cashflow' | 'insights' | 'trading' | 'accounts' | 'vat'

/** Labels follow the web finance tab bar where a tab maps (apps/web/src/app/finance/page.tsx). */
const SEGMENTS: SegmentItem[] = [
  { key: 'summary', label: 'סיכום' },
  { key: 'insights', label: 'תזרים ותובנות' },
  { key: 'accounts', label: 'חשבונות' },
  { key: 'trading', label: 'יומן מסחר' },
  { key: 'cashflow', label: 'תנועות' },
  { key: 'vat', label: 'דיווח מע״מ' },
]

export default function FinanceScreen() {
  const { token } = useAuth()
  const [segment, setSegment] = useState<SegmentKey>('summary')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [summary, setSummary] = useState<Record<string, unknown> | null>(null)
  const hasLoadedOnce = useRef(false)

  // Only the summary is loaded here; every other segment is a self-contained section that
  // fetches (and refreshes) its own data when it mounts.
  const loadSummary = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token) return
      mode === 'refresh' ? setRefreshing(true) : setLoading(true)
      setError(null)
      try {
        setSummary((await fetchFinanceSummary(token)) as Record<string, unknown>)
        hasLoadedOnce.current = true
      } catch (err) {
        setError(err instanceof Error ? err.message : 'טעינה נכשלה')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [token],
  )

  useEffect(() => {
    if (segment === 'summary') void loadSummary(hasLoadedOnce.current ? 'refresh' : 'initial')
  }, [segment, loadSummary])

  // Refetch the summary on every focus too (e.g. a transaction added elsewhere).
  useFocusEffect(
    useCallback(() => {
      if (!token || !hasLoadedOnce.current || segment !== 'summary') return
      void loadSummary('refresh')
    }, [token, segment, loadSummary]),
  )

  const summaryBars = useMemo(() => {
    if (!summary) return []
    return [
      { label: 'הכנסות', value: asNum(summary.monthlyIncome), color: colors.success },
      { label: 'הוצאות', value: asNum(summary.monthlyExpenses), color: colors.coral },
      { label: 'נטו', value: asNum(summary.monthlyNet), color: colors.accent },
    ]
  }, [summary])

  const renderSummary = () => {
    if (loading && !refreshing) {
      return (
        <View style={styles.center}>
          <ActivityIndicator color={colors.accent} size="large" />
        </View>
      )
    }
    if (!summary) return <EmptyState icon="💰" text="אין נתוני סיכום" compact />
    return (
      <ScrollView
        contentContainerStyle={styles.scrollPad}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void loadSummary('refresh')} tintColor={colors.accent} />
        }
      >
        <View style={styles.kpiRow}>
          <KpiCard value={fmtMoney(summary.monthlyIncome)} label="הכנסות החודש" color={colors.success} />
          <KpiCard value={fmtMoney(summary.monthlyExpenses)} label="הוצאות החודש" color={colors.coral} />
        </View>
        <View style={styles.kpiRow}>
          <KpiCard value={fmtMoney(summary.monthlyNet)} label="נטו החודש" />
          <KpiCard value={asNum(summary.totalTransactions)} label="תנועות" color={colors.info} />
        </View>
        <View style={styles.kpiRow}>
          <KpiCard value={asNum(summary.tradesThisMonth)} label="עסקאות החודש" />
          <KpiCard
            value={fmtMoney(summary.realizedPnl)}
            label="P&L ממומש"
            color={asNum(summary.realizedPnl) >= 0 ? colors.success : colors.coral}
          />
        </View>
        {summaryBars.length > 0 ? (
          <Card style={styles.block}>
            <SectionHeader title="מגמת החודש" style={styles.sectionInline} />
            <SimpleBars data={summaryBars} />
          </Card>
        ) : null}
        {Array.isArray(summary.openPositions) && summary.openPositions.length > 0 ? (
          <Card style={styles.block}>
            <SectionHeader title="פוזיציות פתוחות" style={styles.sectionInline} />
            {(summary.openPositions as Array<Record<string, unknown>>).slice(0, 5).map((p, i) => (
              <ListRow
                key={String(p.symbol ?? i)}
                label={String(p.symbol ?? '—')}
                value={`${asNum(p.sharesOwned)} יח׳`}
                subtitle={`ממוצע ${fmtMoney(p.avgCost)}`}
              />
            ))}
          </Card>
        ) : null}
      </ScrollView>
    )
  }

  const body = (() => {
    if (!token) return null
    switch (segment) {
      case 'summary':
        return renderSummary()
      case 'cashflow':
        return <TransactionsSection token={token} />
      case 'insights':
        return <InsightsSection token={token} />
      case 'trading':
        return <TradingSection token={token} />
      case 'accounts':
        return <AccountsSection token={token} />
      case 'vat':
        return <VatSection token={token} />
    }
  })()

  return (
    <View style={styles.flex}>
      <View style={styles.segmentWrap}>
        <SegmentControl
          segments={SEGMENTS}
          selected={segment}
          onSelect={(k) => setSegment(k as SegmentKey)}
        />
      </View>
      {error && segment === 'summary' ? <Text style={styles.error}>{error}</Text> : null}
      <View style={styles.flex}>{body}</View>
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  segmentWrap: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4 },
  scrollPad: { padding: 16, paddingBottom: 32, gap: 12 },
  kpiRow: { flexDirection: 'row-reverse', gap: 10 },
  block: { marginTop: 4 },
  sectionInline: { paddingHorizontal: 0, paddingTop: 0 },
  error: {
    color: colors.error,
    textAlign: 'center',
    writingDirection: 'rtl',
    paddingHorizontal: 16,
    paddingBottom: 4,
  },
})
