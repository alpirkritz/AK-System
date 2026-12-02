import * as DocumentPicker from 'expo-document-picker'
import { useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native'
import { FilterChips } from '../FilterChips'
import { OptionPickerSheet } from '../OptionPickerSheet'
import { Text, TextInput } from '../Text'
import { createVatEntry, parseInvoice } from '../../lib/data'
import { updateVatEntry } from '../../lib/data-finance'
import { fmtMoneyExact } from '../../lib/finance-format'
import { colors, radius } from '../../lib/theme'
import {
  applyInvoiceOcr,
  applyVatCategory,
  computeVatBreakdown,
  DEDUCTION_OPTIONS,
  emptyVatForm,
  fmtPct,
  invoiceMimeType,
  parseDecimal,
  periodFromDate,
  VAT_CATEGORIES,
  vatFormFromEntry,
  vatPayload,
  type InvoiceOcrResult,
  type VatEntryRow,
  type VatFormState,
} from '../../lib/vat'
import { Field, fin, FormModal, SelectButton } from '../SheetForm'

/** Invoices bigger than this are refused before they are base64-encoded into one JSON request. */
const MAX_INVOICE_BYTES = 8 * 1024 * 1024

type Props = {
  token: string
  /** null = a new entry (with the invoice OCR drop zone); a row = edit it. */
  entry: VatEntryRow | null
  onClose: () => void
  onSaved: () => void
}

/**
 * Add / edit one VAT entry — the phone version of the web VatTab `EntryForm`: pick a PDF or a
 * photo of the invoice, let `vat.parseInvoice` pre-fill the form, review, save.
 * Mount it only while it is open; the form state starts from `entry` on mount.
 */
export function VatEntryForm({ token, entry, onClose, onSaved }: Props) {
  const isEdit = !!entry
  const [form, setForm] = useState<VatFormState>(() => (entry ? vatFormFromEntry(entry) : emptyVatForm()))
  const [ocrFields, setOcrFields] = useState<string[]>([])
  const [ocrLoading, setOcrLoading] = useState(false)
  const [ocrNote, setOcrNote] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pickingCategory, setPickingCategory] = useState(false)
  const scrollRef = useRef<ScrollView>(null)

  const selectedCat = VAT_CATEGORIES.find((c) => c.id === form.categoryId)
  const categoryOptions = useMemo(
    () =>
      VAT_CATEGORIES.map((c) => ({
        id: c.id,
        label: c.label,
        meta: c.entryType === 'income' ? 'הכנסות' : `הוצאות · ${fmtPct(c.defaultDeductionPercent)}`,
      })),
    [],
  )

  const amount = parseDecimal(form.amount)
  const deduction = parseDecimal(form.deductionPercent)
  const preview = computeVatBreakdown(form.entryType, amount, deduction, form.isVatExempt)
  const badge = (field: string) => ocrFields.includes(field)

  const pickInvoice = async () => {
    if (ocrLoading) return
    setError(null)
    setOcrNote(null)
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['image/*', 'application/pdf'],
        copyToCacheDirectory: true,
      })
      if (result.canceled || result.assets.length === 0) return
      const asset = result.assets[0]
      const mime = invoiceMimeType(asset.name, asset.mimeType)
      if (!mime) {
        setError('אפשר להעלות רק PDF, JPG או PNG')
        return
      }
      if ((asset.size ?? 0) > MAX_INVOICE_BYTES) {
        setError('הקובץ גדול מדי (עד 8MB)')
        return
      }
      setOcrLoading(true)
      setOcrFields([])
      // Same `/legacy` string API lib/voice.ts uses for the voice-print sample.
      const { readAsStringAsync, EncodingType } = await import('expo-file-system/legacy')
      const base64 = await readAsStringAsync(asset.uri, { encoding: EncodingType.Base64 })
      const parsed = (await parseInvoice(token, base64, mime)) as InvoiceOcrResult | null
      // Which fields the OCR filled depends only on the answer, never on what is already typed.
      const touched = applyInvoiceOcr(emptyVatForm(), parsed).touched
      setForm((current) => applyInvoiceOcr(current, parsed).form)
      setOcrFields(touched)
      setOcrNote(touched.length > 0 ? 'החשבונית נותחה — בדוק את הפרטים לפני השמירה' : 'לא זוהו פרטים בחשבונית — מלא ידנית')
    } catch (err) {
      setError(err instanceof Error ? `ניתוח החשבונית נכשל: ${err.message}` : 'ניתוח החשבונית נכשל')
    } finally {
      setOcrLoading(false)
    }
  }

  const save = async () => {
    if (saving) return
    const built = vatPayload(form)
    if (!built.ok) {
      setError(built.error)
      return
    }
    setSaving(true)
    setError(null)
    try {
      if (entry) {
        await updateVatEntry(token, entry.id, built.payload)
      } else {
        // The server files the entry under the invoice date's period regardless; these two
        // fields are still required by `vat.create`.
        const derived = periodFromDate(built.payload.date)
        await createVatEntry(token, { year: derived.year, period: derived.period, ...built.payload })
      }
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
      title={isEdit ? 'עריכת רשומה' : 'הוספת רשומה'}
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
            style={[fin.primaryBtn, (saving || ocrLoading) && fin.disabled]}
            disabled={saving || ocrLoading}
            onPress={() => void save()}
            accessibilityRole="button"
          >
            <Text style={fin.primaryBtnText}>{saving ? 'שומר...' : isEdit ? 'עדכן רשומה' : '+ הוסף רשומה'}</Text>
          </Pressable>
        </>
      }
    >
      {!isEdit ? (
        <Pressable
          onPress={() => void pickInvoice()}
          disabled={ocrLoading}
          accessibilityRole="button"
          accessibilityLabel="העלה חשבונית למילוי אוטומטי"
          style={({ pressed }) => [styles.dropZone, ocrLoading && styles.dropZoneBusy, pressed && fin.pressed]}
        >
          {ocrLoading ? (
            <>
              <ActivityIndicator color={colors.accent} />
              <Text style={styles.dropBusyText}>מנתח חשבונית...</Text>
            </>
          ) : (
            <>
              <Text style={styles.dropIcon}>📄</Text>
              <Text style={styles.dropText}>העלה חשבונית (PDF / תמונה) למילוי אוטומטי</Text>
            </>
          )}
        </Pressable>
      ) : null}
      {ocrNote ? <Text style={fin.muted}>{ocrNote}</Text> : null}

      <Field label="קטגוריה" badge={badge('category')}>
        <SelectButton
          value={selectedCat ? selectedCat.label : null}
          onPress={() => setPickingCategory(true)}
          accessibilityLabel="בחר קטגוריה"
        />
      </Field>

      <View style={styles.twoCol}>
        <View style={styles.col}>
          <Field label="תאריך" badge={badge('date')}>
            <TextInput
              style={fin.input}
              value={form.date}
              onChangeText={(date) => setForm((f) => ({ ...f, date }))}
              placeholder="YYYY-MM-DD"
              placeholderTextColor={colors.textFaint}
              keyboardType="numbers-and-punctuation"
              autoCorrect={false}
              textAlign="center"
              maxLength={10}
            />
          </Field>
        </View>
        <View style={styles.col}>
          <Field label="מס׳ חשבונית" badge={badge('invoiceNumber')}>
            <TextInput
              style={fin.input}
              value={form.invoiceNumber}
              onChangeText={(invoiceNumber) => setForm((f) => ({ ...f, invoiceNumber }))}
              placeholder="לדוגמה: 10024"
              placeholderTextColor={colors.textFaint}
              autoCorrect={false}
              textAlign="right"
            />
          </Field>
        </View>
      </View>

      <Field label="פרטים" badge={badge('description')}>
        <TextInput
          style={fin.input}
          value={form.description}
          onChangeText={(description) => setForm((f) => ({ ...f, description }))}
          placeholder="תיאור ההוצאה/הכנסה"
          placeholderTextColor={colors.textFaint}
          textAlign="right"
        />
      </Field>

      <Field label="סכום כולל מע״מ" badge={badge('amount')}>
        <TextInput
          style={fin.input}
          value={form.amount}
          onChangeText={(value) => setForm((f) => ({ ...f, amount: value }))}
          placeholder="0.00"
          placeholderTextColor={colors.textFaint}
          keyboardType="decimal-pad"
          textAlign="right"
        />
      </Field>

      {form.entryType === 'expense' ? (
        <Field label="אחוז ניכוי">
          <View style={styles.chipsBleed}>
            <FilterChips
              items={DEDUCTION_OPTIONS.map((p) => ({ key: String(p), label: fmtPct(p) }))}
              selectedKey={String(parseDecimal(form.deductionPercent))}
              onSelect={(key) => setForm((f) => ({ ...f, deductionPercent: key }))}
            />
          </View>
        </Field>
      ) : null}

      {form.entryType === 'expense' ? (
        <View style={styles.switchRow}>
          <Switch
            value={form.isVatExempt}
            onValueChange={(isVatExempt) => setForm((f) => ({ ...f, isVatExempt }))}
            trackColor={{ false: colors.border, true: colors.accent }}
            thumbColor="#fff"
            accessibilityLabel="פטור ממע״מ"
          />
          <View style={styles.switchText}>
            <View style={styles.switchLabelRow}>
              <Text style={fin.body}>פטור ממע״מ (ארנונה, ועד בית, ביטוח לאומי וכו׳)</Text>
            </View>
            {badge('isVatExempt') ? <Text style={fin.muted}>סומן אוטומטית מהחשבונית</Text> : null}
          </View>
        </View>
      ) : null}

      <Field label="שער דולר (אופציונלי)">
        <TextInput
          style={fin.input}
          value={form.dollarRate}
          onChangeText={(dollarRate) => setForm((f) => ({ ...f, dollarRate }))}
          placeholder="למשל 3.90"
          placeholderTextColor={colors.textFaint}
          keyboardType="decimal-pad"
          textAlign="right"
        />
      </Field>

      {amount > 0 ? (
        <View style={styles.preview}>
          <Text style={fin.label}>פירוט מחושב:</Text>
          {form.entryType === 'income' ? (
            form.isVatExempt ? (
              <Text style={fin.body}>
                הכנסה פטורת מע״מ: <Text style={styles.good}>{fmtMoneyExact(amount)}</Text>
              </Text>
            ) : (
              <>
                <Text style={fin.body}>
                  הכנסה כולל מע״מ: <Text style={styles.good}>{fmtMoneyExact(preview.incomeInclVat)}</Text>
                </Text>
                <Text style={fin.body}>תקבולים ללא מע״מ: {fmtMoneyExact(preview.incomeExclVat)}</Text>
                <Text style={fin.body}>
                  מע״מ עסקאות: <Text style={styles.accent}>{fmtMoneyExact(preview.vatFromIncome)}</Text>
                </Text>
              </>
            )
          ) : form.isVatExempt ? (
            <Text style={fin.body}>
              הוצאה פטורת מע״מ: <Text style={styles.bad}>{fmtMoneyExact(amount)}</Text>
            </Text>
          ) : (
            <>
              <Text style={fin.body}>
                הוצאה מקורית: {fmtMoneyExact(amount)} × {fmtPct(deduction)} ={' '}
                <Text style={styles.bad}>{fmtMoneyExact(preview.computedExpense)}</Text>
              </Text>
              <Text style={fin.body}>הוצאה ללא מע״מ: {fmtMoneyExact(preview.expenseExclVat)}</Text>
              <Text style={fin.body}>
                מע״מ תשומות: <Text style={styles.accent}>{fmtMoneyExact(preview.vatFromExpenses)}</Text>
              </Text>
            </>
          )}
        </View>
      ) : null}

      <OptionPickerSheet
        visible={pickingCategory}
        title="קטגוריה"
        options={categoryOptions}
        selected={[form.categoryId]}
        onChange={(ids) => {
          if (ids[0]) setForm((f) => applyVatCategory(f, ids[0]))
        }}
        onClose={() => setPickingCategory(false)}
      />
    </FormModal>
  )
}

const styles = StyleSheet.create({
  dropZone: {
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: colors.border,
    borderRadius: radius.card,
    minHeight: 88,
    padding: 14,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  dropZoneBusy: { borderColor: colors.accent },
  dropIcon: { fontSize: 24 },
  dropText: { color: colors.textNav, fontSize: 13, textAlign: 'center', writingDirection: 'rtl' },
  dropBusyText: { color: colors.accent, fontSize: 14, writingDirection: 'rtl' },
  twoCol: { flexDirection: 'row-reverse', gap: 10 },
  col: { flex: 1 },
  chipsBleed: { marginHorizontal: -16 },
  switchRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 12, minHeight: 48 },
  switchText: { flex: 1, gap: 2 },
  switchLabelRow: { flexDirection: 'row-reverse' },
  preview: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.pill,
    borderRadius: radius.input,
    padding: 12,
    gap: 4,
  },
  good: { color: colors.success, fontWeight: '600' },
  bad: { color: colors.coral, fontWeight: '600' },
  accent: { color: colors.accent },
})
