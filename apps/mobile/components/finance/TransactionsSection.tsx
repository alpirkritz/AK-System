import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Alert, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native'
import { EmptyState } from '../EmptyState'
import { FilterChips } from '../FilterChips'
import { OptionPickerSheet } from '../OptionPickerSheet'
import { Text, TextInput } from '../Text'
import { setTransactionCategory } from '../../lib/data'
import {
  createTransaction,
  deleteTransaction,
  fetchFinanceCategories,
  fetchTransactions,
  type FinanceTransaction,
} from '../../lib/data-finance'
import {
  asNum,
  categoriesForKind,
  FALLBACK_CATEGORY_LABELS,
  fmtMoney,
  fmtShortDate,
  sourceLabel,
  type FinanceCategory,
} from '../../lib/finance-format'
import { colors } from '../../lib/theme'
import { isIsoDate, parseDecimal } from '../../lib/vat'
import { Field, fin, FormModal, SelectButton } from '../SheetForm'

type DirFilter = 'all' | 'expense' | 'income'

const DIR_FILTERS = [
  { key: 'all', label: 'הכל' },
  { key: 'expense', label: '💸 הוצאות' },
  { key: 'income', label: '💰 הכנסות' },
]

const CURRENCIES = ['ILS', 'USD', 'EUR', 'GBP']

function todayIso(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Cash-flow transactions ("תנועות"): direction filter, re-categorize, delete, manual add. */
export function TransactionsSection({ token }: { token: string }) {
  const [dir, setDir] = useState<DirFilter>('all')
  const [rows, setRows] = useState<FinanceTransaction[]>([])
  const [categories, setCategories] = useState<FinanceCategory[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [picking, setPicking] = useState<{ txn: FinanceTransaction; similar: boolean } | null>(null)
  const [adding, setAdding] = useState(false)
  const requestSeq = useRef(0)

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      const seq = ++requestSeq.current
      mode === 'refresh' ? setRefreshing(true) : setLoading(true)
      setError(null)
      try {
        const next = await fetchTransactions(token, dir === 'all' ? {} : { direction: dir })
        if (seq !== requestSeq.current) return
        setRows(next)
      } catch (err) {
        if (seq !== requestSeq.current) return
        setError(err instanceof Error ? err.message : 'לא הצלחתי לטעון את התנועות')
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [token, dir],
  )

  useEffect(() => {
    void load()
  }, [load])

  // Custom categories live on the server; the built-in list is only a fallback.
  useEffect(() => {
    let alive = true
    fetchFinanceCategories(token)
      .then((list) => {
        if (alive) setCategories(list)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [token])

  const allCategories = useMemo<FinanceCategory[]>(
    () =>
      categories.length > 0
        ? categories
        : FALLBACK_CATEGORY_LABELS.map((label) => ({ id: null, label, color: colors.textMuted, kind: 'expense', builtin: true })),
    [categories],
  )
  const usingFallback = categories.length === 0

  const optionsFor = (kind: 'income' | 'expense' | null) =>
    (usingFallback ? allCategories : categoriesForKind(allCategories, kind)).map((c) => ({
      id: c.label,
      label: c.label,
      meta: c.builtin ? null : 'מותאם',
    }))

  const applyCategory = async (txn: FinanceTransaction, category: string, applyToSimilar: boolean) => {
    const prev = rows
    setRows((list) => list.map((r) => (r.id === txn.id ? { ...r, category } : r)))
    setError(null)
    try {
      await setTransactionCategory(token, { id: txn.id, category, applyToSimilar })
      // Similar rows were re-tagged on the server; pull them rather than guess which.
      if (applyToSimilar) await load('refresh')
    } catch {
      setRows(prev)
      setError('עדכון קטגוריה נכשל')
    }
  }

  const confirmDelete = (txn: FinanceTransaction) => {
    Alert.alert('למחוק את התנועה?', txn.description ?? 'תנועה', [
      { text: 'ביטול', style: 'cancel' },
      {
        text: 'מחק',
        style: 'destructive',
        onPress: async () => {
          setBusyId(txn.id)
          setError(null)
          try {
            await deleteTransaction(token, txn.id)
            setRows((list) => list.filter((r) => r.id !== txn.id))
          } catch (err) {
            setError(err instanceof Error ? err.message : 'מחיקה נכשלה')
          } finally {
            setBusyId(null)
          }
        },
      },
    ])
  }

  const pickingKind = picking ? (picking.txn.direction === 'income' ? 'income' : 'expense') : null

  return (
    <>
      <FlatList
        data={loading ? [] : rows}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listPad}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void load('refresh')} tintColor={colors.accent} />
        }
        ListHeaderComponent={
          <View style={styles.header}>
            <FilterChips items={DIR_FILTERS} selectedKey={dir} onSelect={(key) => setDir(key as DirFilter)} />
            <View style={styles.headerPad}>
              <Pressable style={fin.primaryBtn} onPress={() => setAdding(true)} accessibilityRole="button">
                <Text style={fin.primaryBtnText}>+ הוספה ידנית</Text>
              </Pressable>
              <Text style={fin.muted}>לחיצה על הקטגוריה משנה אותה; לחיצה ארוכה מחילה אותה גם על תנועות דומות.</Text>
              {error ? (
                <Text style={fin.error} accessibilityRole="alert">
                  {error}
                </Text>
              ) : null}
            </View>
          </View>
        }
        ListEmptyComponent={
          loading ? (
            <View style={fin.center}>
              <ActivityIndicator color={colors.accent} />
            </View>
          ) : (
            <EmptyState icon="📂" text="אין רשומות עדיין" hint="ייבא מהבנק בחשבונות או הוסף ידנית" />
          )
        }
        renderItem={({ item }) => {
          const income = item.direction === 'income'
          const busy = busyId === item.id
          return (
            <View style={[styles.row, busy && fin.disabled]}>
              <View style={fin.rowBetween}>
                <Text style={[fin.bodyStrong, styles.flexText]} numberOfLines={2}>
                  {item.description || 'ללא תיאור'}
                </Text>
                <Text style={[fin.amount, { color: income ? colors.success : colors.coral }]}>
                  {income ? '+' : '−'}
                  {fmtMoney(Math.abs(asNum(item.amount)), item.currency)}
                </Text>
              </View>
              <View style={fin.rowWrap}>
                <Text style={fin.muted}>{fmtShortDate(item.transactionDate)}</Text>
                <View style={fin.pill}>
                  <Text style={fin.pillText}>{sourceLabel(item.source)}</Text>
                </View>
                {item.currency && item.currency !== 'ILS' ? (
                  <View style={fin.pill}>
                    <Text style={fin.pillText}>{item.currency}</Text>
                  </View>
                ) : null}
              </View>
              <View style={styles.actions}>
                <Pressable
                  style={[fin.secondaryBtn, styles.categoryBtn]}
                  onPress={() => setPicking({ txn: item, similar: false })}
                  onLongPress={() => setPicking({ txn: item, similar: true })}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={`${item.description ?? 'תנועה'} — שנה קטגוריה`}
                  accessibilityHint="לחיצה ארוכה מחילה על תנועות דומות"
                >
                  <Text style={fin.secondaryBtnText} numberOfLines={1}>
                    {item.category ?? 'ללא סיווג'} ▾
                  </Text>
                </Pressable>
                <Pressable
                  style={fin.dangerBtn}
                  onPress={() => confirmDelete(item)}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={`מחק ${item.description ?? 'תנועה'}`}
                >
                  <Text style={fin.dangerBtnText}>{busy ? 'מוחק…' : 'מחק'}</Text>
                </Pressable>
              </View>
            </View>
          )
        }}
      />

      <OptionPickerSheet
        visible={picking !== null}
        title={picking?.similar ? 'קטגוריה — גם לתנועות דומות' : 'שנה קטגוריה'}
        options={optionsFor(pickingKind)}
        selected={picking?.txn.category ? [picking.txn.category] : []}
        onChange={(ids) => {
          if (picking && ids[0]) void applyCategory(picking.txn, ids[0], picking.similar)
        }}
        onClose={() => setPicking(null)}
      />

      {adding ? (
        <ManualTransactionForm
          token={token}
          optionsFor={optionsFor}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false)
            void load('refresh')
          }}
        />
      ) : null}
    </>
  )
}

function ManualTransactionForm({
  token,
  optionsFor,
  onClose,
  onSaved,
}: {
  token: string
  optionsFor: (kind: 'income' | 'expense' | null) => { id: string; label: string; meta: string | null }[]
  onClose: () => void
  onSaved: () => void
}) {
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState('ILS')
  const [direction, setDirection] = useState<'expense' | 'income'>('expense')
  const [category, setCategory] = useState('אחר')
  const [description, setDescription] = useState('')
  const [date, setDate] = useState(todayIso)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pickingCategory, setPickingCategory] = useState(false)
  const scrollRef = useRef<ScrollView>(null)

  const options = optionsFor(direction)

  const changeDirection = (next: 'expense' | 'income') => {
    setDirection(next)
    // A category of the other direction would be filed under the wrong kind.
    const valid = optionsFor(next)
    if (!valid.some((o) => o.id === category)) setCategory(valid.some((o) => o.id === 'אחר') ? 'אחר' : (valid[0]?.id ?? 'אחר'))
  }

  const save = async () => {
    if (saving) return
    const value = parseDecimal(amount)
    if (!(value > 0)) return setError('יש להזין סכום גדול מאפס')
    if (!description.trim()) return setError('יש להזין תיאור')
    if (!isIsoDate(date)) return setError('תאריך בפורמט YYYY-MM-DD')
    setSaving(true)
    setError(null)
    try {
      await createTransaction(token, {
        amount: value,
        currency,
        direction,
        category,
        description: description.trim(),
        transactionDate: date.trim(),
      })
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'השמירה נכשלה')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormModal
      visible
      title="הוספה ידנית"
      onClose={onClose}
      scrollRef={scrollRef}
      footer={
        <>
          {error ? (
            <Text style={fin.error} accessibilityRole="alert">
              {error}
            </Text>
          ) : null}
          <Pressable
            style={[fin.primaryBtn, saving && fin.disabled]}
            disabled={saving}
            onPress={() => void save()}
            accessibilityRole="button"
          >
            <Text style={fin.primaryBtnText}>{saving ? 'שומר...' : '+ הוסף רשומה'}</Text>
          </Pressable>
        </>
      }
    >
      <Field label="סכום">
        <TextInput
          style={fin.input}
          value={amount}
          onChangeText={setAmount}
          placeholder="0.00"
          placeholderTextColor={colors.textFaint}
          keyboardType="decimal-pad"
          textAlign="right"
        />
      </Field>

      <Field label="מטבע">
        <View style={styles.bleed}>
          <FilterChips items={CURRENCIES.map((c) => ({ key: c, label: c }))} selectedKey={currency} onSelect={setCurrency} />
        </View>
      </Field>

      <Field label="סוג">
        <View style={styles.bleed}>
          <FilterChips
            items={[
              { key: 'expense', label: '💸 הוצאה', color: colors.coral },
              { key: 'income', label: '💰 הכנסה', color: colors.success },
            ]}
            selectedKey={direction}
            onSelect={(key) => changeDirection(key as 'expense' | 'income')}
          />
        </View>
      </Field>

      <Field label="קטגוריה">
        <SelectButton value={category} onPress={() => setPickingCategory(true)} accessibilityLabel="בחר קטגוריה" />
      </Field>

      <Field label="תיאור">
        <TextInput
          style={fin.input}
          value={description}
          onChangeText={setDescription}
          placeholder="לדוגמה: קניות בסופר"
          placeholderTextColor={colors.textFaint}
          textAlign="right"
        />
      </Field>

      <Field label="תאריך">
        <TextInput
          style={fin.input}
          value={date}
          onChangeText={setDate}
          placeholder="YYYY-MM-DD"
          placeholderTextColor={colors.textFaint}
          keyboardType="numbers-and-punctuation"
          autoCorrect={false}
          textAlign="center"
          maxLength={10}
        />
      </Field>

      <OptionPickerSheet
        visible={pickingCategory}
        title="בחר קטגוריה"
        options={options}
        selected={[category]}
        onChange={(ids) => {
          if (ids[0]) setCategory(ids[0])
        }}
        onClose={() => setPickingCategory(false)}
      />
    </FormModal>
  )
}

const styles = StyleSheet.create({
  listPad: { paddingBottom: 32, flexGrow: 1 },
  header: { paddingTop: 4, gap: 4 },
  headerPad: { paddingHorizontal: 16, paddingBottom: 8, gap: 8 },
  flexText: { flex: 1 },
  row: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  actions: { flexDirection: 'row-reverse', gap: 8 },
  categoryBtn: { flex: 1 },
  bleed: { marginHorizontal: -16 },
})
