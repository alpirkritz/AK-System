import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native'
import { Card } from '../Card'
import { EmptyState } from '../EmptyState'
import { FilterChips } from '../FilterChips'
import { KpiCard } from '../KpiCard'
import { Text } from '../Text'
import {
  deleteVatEntry,
  fetchVatAnnualSummary,
  fetchVatEntries,
  fetchVatSummary,
  type VatAnnualSummary,
  type VatPeriodSummary,
} from '../../lib/data-finance'
import { fmtMoneyExact, fmtShortDate } from '../../lib/finance-format'
import { colors } from '../../lib/theme'
import {
  BIMONTHLY_PERIODS,
  entryBreakdown,
  fmtPct,
  getCurrentPeriod,
  TAX_CODE_LABELS,
  VAT_RATE,
  type VatEntryRow,
} from '../../lib/vat'
import { fin } from '../SheetForm'
import { VatEntryForm } from './VatEntryForm'

const ANNUAL = 'annual'

/** VAT reporting tab: year + bimonthly period, the period's entries, and the annual summary. */
export function VatSection({ token }: { token: string }) {
  const current = useMemo(() => getCurrentPeriod(), [])
  const [year, setYear] = useState(current.year)
  const [period, setPeriod] = useState<number | typeof ANNUAL>(current.period)
  const [entries, setEntries] = useState<VatEntryRow[]>([])
  const [summary, setSummary] = useState<VatPeriodSummary | null>(null)
  const [annual, setAnnual] = useState<VatAnnualSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<VatEntryRow | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  // Only the latest request may write state: switching period quickly must not show stale rows.
  const requestSeq = useRef(0)

  const isAnnual = period === ANNUAL
  const years = useMemo(() => [current.year - 1, current.year, current.year + 1], [current.year])

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      const seq = ++requestSeq.current
      mode === 'refresh' ? setRefreshing(true) : setLoading(true)
      setError(null)
      try {
        if (period === ANNUAL) {
          const next = await fetchVatAnnualSummary(token, year)
          if (seq !== requestSeq.current) return
          setAnnual(next)
        } else {
          const [rows, sum] = await Promise.all([
            fetchVatEntries(token, year, period),
            fetchVatSummary(token, year, period),
          ])
          if (seq !== requestSeq.current) return
          setEntries(rows)
          setSummary(sum)
        }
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
    [token, year, period],
  )

  useEffect(() => {
    void load()
  }, [load])

  const openAdd = () => {
    setEditing(null)
    setFormOpen(true)
  }

  const openEdit = (entry: VatEntryRow) => {
    setEditing(entry)
    setFormOpen(true)
  }

  const confirmDelete = (entry: VatEntryRow) => {
    Alert.alert(`למחוק את הרשומה "${entry.description}"?`, 'פעולה זו לא ניתנת לביטול.', [
      { text: 'ביטול', style: 'cancel' },
      {
        text: 'מחק',
        style: 'destructive',
        onPress: async () => {
          setDeletingId(entry.id)
          setError(null)
          try {
            await deleteVatEntry(token, entry.id)
            await load('refresh')
          } catch (err) {
            setError(err instanceof Error ? err.message : 'מחיקה נכשלה')
          } finally {
            setDeletingId(null)
          }
        },
      },
    ])
  }

  const periodChips = [
    ...BIMONTHLY_PERIODS.map((p) => ({ key: String(p.index), label: p.label })),
    { key: ANNUAL, label: 'סיכום שנתי' },
  ]

  return (
    <>
      <ScrollView
        contentContainerStyle={fin.scrollPad}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void load('refresh')} tintColor={colors.accent} />
        }
      >
        <View style={styles.bleed}>
          <FilterChips
            items={years.map((y) => ({ key: String(y), label: String(y) }))}
            selectedKey={String(year)}
            onSelect={(key) => setYear(Number(key))}
          />
          <FilterChips
            items={periodChips}
            selectedKey={String(period)}
            onSelect={(key) => setPeriod(key === ANNUAL ? ANNUAL : Number(key))}
          />
        </View>

        {!isAnnual ? (
          <Pressable style={fin.primaryBtn} onPress={openAdd} accessibilityRole="button">
            <Text style={fin.primaryBtnText}>+ הוסף רשומה</Text>
          </Pressable>
        ) : null}

        {error ? (
          <Text style={fin.error} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}

        {loading ? (
          <View style={fin.center}>
            <ActivityIndicator color={colors.accent} />
          </View>
        ) : isAnnual ? (
          <AnnualView data={annual} year={year} />
        ) : (
          <>
            <View style={fin.kpiRow}>
              <KpiCard
                value={fmtMoneyExact(summary?.totalIncomeInclVat ?? 0)}
                label="הכנסות כולל מע״מ"
                color={colors.success}
              />
              <KpiCard value={fmtMoneyExact(summary?.totalIncomeExclVat ?? 0)} label="תקבולים ללא מע״מ" color={colors.text} />
            </View>
            <View style={fin.kpiRow}>
              <KpiCard
                value={fmtMoneyExact((summary?.totalComputedExpense ?? 0) + (summary?.totalVatExemptExpense ?? 0))}
                label="הוצאות מחושב"
                color={colors.coral}
              />
              <KpiCard
                value={fmtMoneyExact(summary?.vatToPay ?? 0)}
                label="מע״מ לתשלום"
                color={(summary?.vatToPay ?? 0) >= 0 ? colors.accent : colors.success}
              />
            </View>
            <Card style={styles.cardGap}>
              <Text style={fin.label}>מע״מ עסקאות / תשומות</Text>
              <Text style={fin.bodyStrong}>
                {fmtMoneyExact(summary?.totalVatFromIncome ?? 0)} / {fmtMoneyExact(summary?.totalVatFromExpenses ?? 0)}
              </Text>
              <Text style={fin.muted}>{summary?.entryCount ?? 0} רשומות</Text>
            </Card>

            {entries.length === 0 ? (
              <EmptyState icon="📋" text="אין רשומות לתקופה זו" hint={'לחץ "הוסף רשומה" כדי להתחיל'} compact />
            ) : (
              <View style={fin.group}>
                {entries.map((entry, idx) => (
                  <EntryRow
                    key={entry.id}
                    entry={entry}
                    index={idx + 1}
                    busy={deletingId === entry.id}
                    onEdit={() => openEdit(entry)}
                    onDelete={() => confirmDelete(entry)}
                  />
                ))}
              </View>
            )}
          </>
        )}
      </ScrollView>

      {formOpen ? (
        <VatEntryForm
          key={editing?.id ?? 'new'}
          token={token}
          entry={editing}
          onClose={() => {
            setFormOpen(false)
            setEditing(null)
          }}
          onSaved={() => {
            setFormOpen(false)
            setEditing(null)
            void load('refresh')
          }}
        />
      ) : null}
    </>
  )
}

function EntryRow({
  entry,
  index,
  busy,
  onEdit,
  onDelete,
}: {
  entry: VatEntryRow
  index: number
  busy: boolean
  onEdit: () => void
  onDelete: () => void
}) {
  const b = entryBreakdown(entry)
  const isIncome = entry.entryType === 'income'
  const gross = isIncome ? (b.incomeInclVat > 0 ? b.incomeInclVat : b.vatExemptIncome) : b.amount
  const vat = b.vatFromIncome > 0 ? b.vatFromIncome : b.vatFromExpenses
  const net = isIncome ? b.incomeExclVat + b.vatExemptIncome : b.totalExpenseForAnnual
  return (
    <View style={[styles.entry, isIncome && styles.entryIncome, busy && fin.disabled]}>
      <View style={fin.rowBetween}>
        <Text style={[fin.bodyStrong, styles.flexText]} numberOfLines={2}>
          {index}. {entry.description}
        </Text>
        <Text style={[fin.amount, { color: isIncome ? colors.success : colors.coral }]}>{fmtMoneyExact(gross)}</Text>
      </View>
      <View style={fin.rowWrap}>
        <View style={fin.pill}>
          <Text style={fin.pillText}>{entry.category}</Text>
        </View>
        {b.exempt ? (
          <View style={[fin.pill, styles.exemptPill]}>
            <Text style={[fin.pillText, { color: colors.accent }]}>פטור</Text>
          </View>
        ) : null}
        <Text style={fin.muted}>{fmtShortDate(entry.date)}</Text>
        {entry.invoiceNumber ? <Text style={fin.muted}>חשבונית {entry.invoiceNumber}</Text> : null}
      </View>
      <Text style={fin.muted}>
        {!isIncome && !b.exempt ? `ניכוי ${fmtPct(b.deduction)} · ` : ''}
        מע״מ {vat > 0 ? fmtMoneyExact(vat) : '—'} · סה״כ ללא מע״מ {fmtMoneyExact(net)}
      </Text>
      <View style={styles.entryActions}>
        <Pressable
          style={[fin.secondaryBtn, styles.entryBtn]}
          onPress={onEdit}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`ערוך ${entry.description}`}
        >
          <Text style={fin.secondaryBtnText}>ערוך</Text>
        </Pressable>
        <Pressable
          style={[fin.dangerBtn, styles.entryBtn]}
          onPress={onDelete}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`מחק ${entry.description}`}
        >
          <Text style={fin.dangerBtnText}>{busy ? 'מוחק…' : 'מחק'}</Text>
        </Pressable>
      </View>
    </View>
  )
}

function AnnualView({ data, year }: { data: VatAnnualSummary | null; year: number }) {
  if (!data || data.groups.length === 0) {
    return <EmptyState icon="📊" text={`אין נתונים לשנת ${year}`} compact />
  }
  return (
    <>
      <View style={fin.kpiRow}>
        <KpiCard value={fmtMoneyExact(data.grandTotalIncomeInclVat)} label="סה״כ הכנסות" color={colors.success} />
        <KpiCard value={fmtMoneyExact(data.grandTotalExpenseForAnnual)} label="סה״כ הוצאות (שנתי)" color={colors.coral} />
      </View>
      <View style={fin.kpiRow}>
        <KpiCard value={fmtMoneyExact(data.grandTotalVatFromIncome)} label="מע״מ עסקאות" color={colors.text} />
        <KpiCard value={fmtMoneyExact(data.grandTotalVatFromExpenses)} label="מע״מ תשומות" color={colors.text} />
      </View>
      <View style={fin.kpiRow}>
        <KpiCard
          value={fmtMoneyExact(data.grandVatToPay)}
          label="סה״כ מע״מ לתשלום"
          color={data.grandVatToPay >= 0 ? colors.accent : colors.success}
        />
      </View>

      {data.groups.map((group) => {
        const expense = group.totalComputedExpense + group.totalVatExemptExpense
        const vat = group.totalVatFromIncome + group.totalVatFromExpenses
        return (
          <Card key={group.taxCode} style={styles.cardGap}>
            <Text style={fin.bodyStrong}>
              סעיף {group.taxCode} — {TAX_CODE_LABELS[group.taxCode] ?? group.taxCode}
            </Text>
            <Text style={fin.muted}>({group.entries.length} רשומות)</Text>
            {group.entries.map((entry) => {
              const b = entryBreakdown(entry)
              const isIncome = entry.entryType === 'income'
              return (
                <View key={entry.id} style={styles.annualRow}>
                  <View style={styles.flexText}>
                    <Text style={fin.body} numberOfLines={1}>
                      {entry.description}
                    </Text>
                    <Text style={fin.muted}>
                      {fmtShortDate(entry.date)}
                      {entry.invoiceNumber ? ` · ${entry.invoiceNumber}` : ''}
                    </Text>
                  </View>
                  <Text style={[fin.amount, styles.annualAmount]}>
                    {fmtMoneyExact(isIncome ? b.incomeExclVat + b.vatExemptIncome : b.totalExpenseForAnnual)}
                  </Text>
                </View>
              )
            })}
            <View style={styles.subtotal}>
              <Text style={fin.label}>סה״כ סעיף {group.taxCode}</Text>
              {group.totalIncomeInclVat > 0 ? (
                <Text style={fin.body}>
                  הכנסה כולל מע״מ: <Text style={{ color: colors.success }}>{fmtMoneyExact(group.totalIncomeInclVat)}</Text>
                </Text>
              ) : null}
              {expense > 0 ? (
                <Text style={fin.body}>
                  הוצאה מחושבת: <Text style={{ color: colors.coral }}>{fmtMoneyExact(expense)}</Text>
                </Text>
              ) : null}
              {vat > 0 ? (
                <Text style={fin.body}>
                  מע״מ: <Text style={{ color: colors.accent }}>{fmtMoneyExact(vat)}</Text>
                </Text>
              ) : null}
              <Text style={fin.bodyStrong}>
                סה״כ ללא מע״מ: {fmtMoneyExact(group.totalIncomeInclVat / (1 + VAT_RATE) + group.totalExpenseForAnnual)}
              </Text>
            </View>
          </Card>
        )
      })}
    </>
  )
}

const styles = StyleSheet.create({
  bleed: { marginHorizontal: -16 },
  cardGap: { gap: 4 },
  flexText: { flex: 1 },
  entry: {
    padding: 14,
    gap: 6,
    backgroundColor: colors.surfaceCard,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  entryIncome: { backgroundColor: colors.success + '0f' },
  exemptPill: { backgroundColor: colors.accent + '22' },
  entryActions: { flexDirection: 'row-reverse', gap: 8, marginTop: 4 },
  entryBtn: { flex: 1 },
  annualRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  annualAmount: { color: colors.text },
  subtotal: {
    marginTop: 4,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: 2,
  },
})
