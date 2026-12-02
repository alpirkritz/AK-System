import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native'
import { Card } from '../Card'
import { EmptyState } from '../EmptyState'
import { FilterChips } from '../FilterChips'
import { KpiCard } from '../KpiCard'
import { SectionHeader } from '../SectionHeader'
import { Text } from '../Text'
import {
  fetchJournal,
  fetchSymbolRanking,
  fetchTradingMetrics,
  syncIbkrEmails,
  type SymbolRanking,
  type TradingJournal,
  type TradingMetrics,
} from '../../lib/data-finance'
import {
  fmtMoney,
  fmtShortDate,
  fmtShortDateTime,
  insightPeriod,
  JOURNAL_PERIODS,
  type JournalPeriod,
} from '../../lib/finance-format'
import { colors } from '../../lib/theme'
import { fin, ResultBanner } from '../SheetForm'

const MAX_TRADES = 40

function pnlColor(n: number): string {
  return n >= 0 ? colors.success : colors.coral
}

/** Trading P&L is in the broker's currency; the journal rows carry it, so use the dominant one. */
function journalCurrency(journal: TradingJournal | null): string {
  return journal?.trades.find((t) => t.currency)?.currency ?? 'USD'
}

function syncStatusLabel(status: string | null | undefined): string {
  if (status === 'ok') return '✓ הצליח'
  if (status === 'error') return '✗ נכשל'
  return '— טרם רץ'
}

/** "יומן מסחר": period selector, realized P&L, the matched-lot metrics, trades and symbol ranking. */
export function TradingSection({ token }: { token: string }) {
  const [period, setPeriod] = useState<JournalPeriod>('today')
  const [journal, setJournal] = useState<TradingJournal | null>(null)
  const [ranking, setRanking] = useState<SymbolRanking | null>(null)
  const [metrics, setMetrics] = useState<TradingMetrics | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [syncResult, setSyncResult] = useState<string | null>(null)
  const requestSeq = useRef(0)

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      const seq = ++requestSeq.current
      mode === 'refresh' ? setRefreshing(true) : setLoading(true)
      setError(null)
      try {
        // The journal is the screen; ranking and metrics are extras that may fail on their own.
        const [nextJournal, nextRanking, nextMetrics] = await Promise.all([
          fetchJournal(token, period),
          fetchSymbolRanking(token, period).catch(() => null),
          fetchTradingMetrics(token, insightPeriod(period)).catch(() => null),
        ])
        if (seq !== requestSeq.current) return
        setJournal(nextJournal)
        setRanking(nextRanking)
        setMetrics(nextMetrics)
      } catch (err) {
        if (seq !== requestSeq.current) return
        setError(err instanceof Error ? err.message : 'טעינה נכשלה')
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [token, period],
  )

  useEffect(() => {
    void load()
  }, [load])

  const onSync = async () => {
    if (syncing) return
    setSyncing(true)
    setSyncResult(null)
    try {
      const res = await syncIbkrEmails(token)
      setSyncResult(`נסרקו ${res.total} מיילים — יובאו ${res.inserted} עסקאות חדשות (${res.skipped} כפולות)`)
      await load('refresh')
    } catch (err) {
      setSyncResult(`שגיאה: ${err instanceof Error ? err.message : 'הסנכרון נכשל'}`)
    } finally {
      setSyncing(false)
    }
  }

  const currency = journalCurrency(journal)
  const trades = journal?.trades ?? []
  const hasRanking = !!ranking && (ranking.winners.length > 0 || ranking.losers.length > 0)

  return (
    <ScrollView
      contentContainerStyle={fin.scrollPad}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => void load('refresh')} tintColor={colors.accent} />
      }
    >
      <View style={styles.bleed}>
        <FilterChips
          items={JOURNAL_PERIODS.map((p) => ({ key: p.key, label: p.label }))}
          selectedKey={period}
          onSelect={(key) => setPeriod(key as JournalPeriod)}
        />
      </View>

      {error ? (
        <Text style={fin.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}

      {loading ? (
        <View style={fin.center}>
          <ActivityIndicator color={colors.accent} size="large" />
        </View>
      ) : !journal ? (
        <EmptyState icon="📈" text="אין נתוני יומן מסחר" compact />
      ) : (
        <>
          <View style={fin.kpiRow}>
            <KpiCard value={journal.tradesCount} label="עסקאות בתקופה" color={colors.text} />
            <KpiCard value={fmtMoney(journal.realizedPnl, currency)} label="P&L ממומש" color={pnlColor(journal.realizedPnl)} />
          </View>
          <View style={fin.kpiRow}>
            <KpiCard value={fmtMoney(journal.buysNotional, currency)} label="קניות" color={colors.info} />
            <KpiCard value={fmtMoney(journal.sellsNotional, currency)} label="מכירות" color={colors.coral} />
          </View>

          <Card style={styles.card}>
            <SectionHeader title="תובנות מסחר" style={fin.sectionInline} />
            {period === 'today' ? <Text style={fin.muted}>לפי השבוע האחרון</Text> : null}
            {!metrics || metrics.matchedSellsCount === 0 ? (
              <>
                <Text style={fin.muted}>אין עדיין מכירות סגורות למדוד לפיהן</Text>
                <Text style={fin.muted}>המדדים מחושבים על מכירות שהותאמו לקנייה קודמת (FIFO)</Text>
              </>
            ) : (
              <>
                <Metric
                  label="אחוז הצלחה"
                  value={metrics.winRate === null ? '—' : `${Math.round(metrics.winRate)}%`}
                  hint={`מתוך ${metrics.matchedSellsCount} מכירות סגורות בתקופה`}
                  color={metrics.winRate !== null && metrics.winRate >= 50 ? colors.success : colors.coral}
                />
                <Metric
                  label="Profit factor"
                  value={metrics.profitFactor === null ? '—' : String(metrics.profitFactor)}
                  hint={
                    metrics.profitFactor === null
                      ? 'אין הפסדים בתקופה, אז אין ביחס למה למדוד'
                      : 'סך הרווחים חלקי סך ההפסדים. מעל 1 = רווחי'
                  }
                  color={metrics.profitFactor !== null && metrics.profitFactor >= 1 ? colors.success : colors.coral}
                />
                <Metric
                  label="תוחלת לעסקה"
                  value={metrics.expectancy === null ? '—' : fmtMoney(metrics.expectancy, currency)}
                  hint="כמה מכניסה בממוצע מכירה סגורה אחת"
                  color={metrics.expectancy !== null ? pnlColor(metrics.expectancy) : colors.text}
                />
                <Metric
                  label="ירידה מקסימלית"
                  value={fmtMoney(metrics.maxDrawdownRealized, currency)}
                  hint="הנפילה הגדולה ביותר מהשיא בעקומת ה-P&L הממומש"
                  color={metrics.maxDrawdownRealized > 0 ? colors.coral : colors.text}
                />
              </>
            )}
          </Card>

          <Card style={styles.card}>
            <SectionHeader title={`עסקאות התקופה (${journal.tradesCount})`} style={fin.sectionInline} />
            {trades.length === 0 ? (
              <>
                <Text style={fin.muted}>אין עסקאות בתקופה זו</Text>
                <Text style={fin.muted}>העסקאות יופיעו אחרי סנכרון מיילי IBKR</Text>
              </>
            ) : (
              <>
                {trades.slice(0, MAX_TRADES).map((t) => (
                  <View key={t.id} style={styles.row}>
                    <View style={styles.flexText}>
                      <Text style={fin.body}>
                        {t.symbol}{' '}
                        <Text style={{ color: t.direction === 'buy' ? colors.info : colors.coral }}>
                          {t.direction === 'buy' ? '▲ קנייה' : '▼ מכירה'}
                        </Text>
                      </Text>
                      <Text style={fin.muted}>
                        {fmtShortDate(t.tradeDate)} · {t.quantity} × {t.price.toLocaleString('he-IL', { maximumFractionDigits: 2 })}
                      </Text>
                    </View>
                    <View style={styles.amountCol}>
                      <Text style={[fin.amount, { color: colors.text }]}>{fmtMoney(t.quantity * t.price, t.currency ?? currency)}</Text>
                      {t.realizedPnl != null ? (
                        <Text style={[styles.pnl, { color: pnlColor(t.realizedPnl) }]}>
                          P&L {fmtMoney(t.realizedPnl, t.currency ?? currency)}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                ))}
                {trades.length > MAX_TRADES ? (
                  <Text style={fin.muted}>מוצגות {MAX_TRADES} העסקאות האחרונות מתוך {trades.length}</Text>
                ) : null}
              </>
            )}
          </Card>

          <Card style={styles.card}>
            <SectionHeader title="איפה הרווחתי ואיפה הפסדתי" style={fin.sectionInline} />
            {!hasRanking ? (
              <Text style={fin.muted}>אין מספיק מכירות ממומשות לדירוג עדיין</Text>
            ) : (
              <View style={styles.rankCols}>
                <RankColumn title="מנצחים" color={colors.success} entries={ranking?.winners ?? []} currency={currency} />
                <RankColumn title="מפסידים" color={colors.coral} entries={ranking?.losers ?? []} currency={currency} />
              </View>
            )}
          </Card>

          <Card style={styles.card}>
            <SectionHeader title="סנכרון מ-Gmail (IBKR)" style={fin.sectionInline} />
            <Text style={fin.muted}>
              סורק את ה-Gmail שלך לאיתור מיילי אישור עסקאות מ-Interactive Brokers ומייבא אותם אוטומטית.
            </Text>
            <Text style={fin.muted}>
              סנכרון אחרון: {fmtShortDateTime(journal.lastSync?.at)} · {syncStatusLabel(journal.lastSync?.status)}
            </Text>
            <Pressable
              style={[fin.primaryBtn, syncing && fin.disabled]}
              disabled={syncing}
              onPress={() => void onSync()}
              accessibilityRole="button"
            >
              <Text style={fin.primaryBtnText}>{syncing ? '⏳ סורק מיילים...' : '📧 סנכרן עסקאות IBKR'}</Text>
            </Pressable>
            <ResultBanner text={syncResult} />
          </Card>
        </>
      )}
    </ScrollView>
  )
}

function Metric({ label, value, hint, color }: { label: string; value: string; hint: string; color: string }) {
  return (
    <View style={styles.row}>
      <View style={styles.flexText}>
        <Text style={fin.body}>{label}</Text>
        <Text style={fin.muted}>{hint}</Text>
      </View>
      <Text style={[styles.metricValue, { color }]}>{value}</Text>
    </View>
  )
}

function RankColumn({
  title,
  color,
  entries,
  currency,
}: {
  title: string
  color: string
  entries: { symbol: string; realizedPnl: number }[]
  currency: string
}) {
  return (
    <View style={styles.rankCol}>
      <Text style={[fin.label, { color }]}>{title}</Text>
      {entries.length === 0 ? (
        <Text style={fin.muted}>אין נתונים</Text>
      ) : (
        entries.map((e) => (
          <View key={e.symbol} style={fin.rowBetween}>
            <Text style={fin.body}>{e.symbol}</Text>
            <Text style={[styles.pnl, { color }]}>{fmtMoney(e.realizedPnl, currency)}</Text>
          </View>
        ))
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  bleed: { marginHorizontal: -16 },
  card: { gap: 8 },
  flexText: { flex: 1 },
  row: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  amountCol: { alignItems: 'flex-start', gap: 2 },
  pnl: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  metricValue: { fontSize: 18, fontWeight: '700', fontVariant: ['tabular-nums'] },
  rankCols: { flexDirection: 'row-reverse', gap: 16 },
  rankCol: { flex: 1, gap: 6 },
})
