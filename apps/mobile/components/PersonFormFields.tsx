import { useState } from 'react'
import { Platform, Pressable, StyleSheet, View } from 'react-native'
import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker'
import { Text, TextInput } from './Text'
import { ColorSwatches } from './ColorSwatches'
import {
  GOAL_OPTIONS,
  PERSON_COLORS,
  parseTags,
  shortDateLabel,
  toggleTag,
  type PersonForm,
} from '../lib/people-helpers'
import { colors, radius } from '../lib/theme'

type Props = {
  form: PersonForm
  onChange: (patch: Partial<PersonForm>) => void
  /** Values already used on other contacts, offered as one-tap suggestions. */
  options: { tags: string[]; goals: string[]; expertIn: string[] }
}

/** Local-time YYYY-MM-DD — `toISOString()` would shift the day across timezones. */
function toDateInput(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function parseDateInput(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) ? null : date
}

/** Comma-separated values as removable chips, plus suggestions and a free-text add. */
function TagListEditor({
  label,
  value,
  suggestions,
  placeholder,
  onChange,
}: {
  label: string
  value: string
  suggestions: string[]
  placeholder: string
  onChange: (next: string) => void
}) {
  const [draft, setDraft] = useState('')
  const selected = parseTags(value)
  const offered = suggestions.filter((s) => !selected.includes(s)).slice(0, 12)

  const addDraft = () => {
    // A pasted "a, b" adds both.
    const next = parseTags(draft).reduce((acc, tag) => (parseTags(acc).includes(tag) ? acc : toggleTag(acc, tag)), value)
    setDraft('')
    if (next !== value) onChange(next)
  }

  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      {selected.length > 0 ? (
        <View style={styles.chips}>
          {selected.map((tag) => (
            <Pressable
              key={tag}
              onPress={() => onChange(toggleTag(value, tag))}
              style={[styles.chip, styles.chipActive]}
              accessibilityRole="button"
              accessibilityLabel={`הסר ${tag}`}
            >
              <Text style={[styles.chipText, styles.chipTextActive]}>{tag} ✕</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <TextInput
        value={draft}
        onChangeText={setDraft}
        onSubmitEditing={addDraft}
        onBlur={addDraft}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        style={styles.input}
        textAlign="right"
        returnKeyType="done"
        submitBehavior="submit"
      />
      {offered.length > 0 ? (
        <View style={styles.chips}>
          {offered.map((tag) => (
            <Pressable
              key={tag}
              onPress={() => onChange(toggleTag(value, tag))}
              style={styles.chip}
              accessibilityRole="button"
              accessibilityLabel={`הוסף ${tag}`}
            >
              <Text style={styles.chipText}>+ {tag}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  )
}

/** The contact form, with the same fields and sections as the web PersonModal. */
export function PersonFormFields({ form, onChange, options }: Props) {
  const [pickerOpen, setPickerOpen] = useState(false)

  const goals = (() => {
    const base: string[] = options.goals.length > 0 ? options.goals : [...GOAL_OPTIONS]
    return form.goal && !base.includes(form.goal) ? [form.goal, ...base] : base
  })()

  const onPickDate = (event: DateTimePickerEvent, picked?: Date) => {
    // Android owns its own dialog and fires once; iOS keeps the inline picker
    // mounted until the user dismisses it explicitly.
    if (Platform.OS !== 'ios') setPickerOpen(false)
    if (event.type === 'dismissed' || !picked) return
    onChange({ lastContact: toDateInput(picked) })
  }

  return (
    <View>
      <Text style={styles.section}>פרטים בסיסיים</Text>

      <Text style={styles.label}>שם מלא</Text>
      <TextInput
        value={form.name}
        onChangeText={(name) => onChange({ name })}
        placeholder="שם"
        placeholderTextColor={colors.textMuted}
        style={styles.input}
        textAlign="right"
      />

      <Text style={styles.label}>תפקיד</Text>
      <TextInput
        value={form.role}
        onChangeText={(role) => onChange({ role })}
        placeholder="תפקיד"
        placeholderTextColor={colors.textMuted}
        style={styles.input}
        textAlign="right"
      />

      <Text style={styles.label}>Job Title</Text>
      <TextInput
        value={form.jobTitle}
        onChangeText={(jobTitle) => onChange({ jobTitle })}
        placeholder="Co-founder & CEO"
        placeholderTextColor={colors.textMuted}
        style={styles.input}
        textAlign="right"
      />

      <Text style={styles.label}>חברה</Text>
      <TextInput
        value={form.company}
        onChangeText={(company) => onChange({ company })}
        placeholder="שם חברה"
        placeholderTextColor={colors.textMuted}
        style={styles.input}
        textAlign="right"
      />

      <Text style={styles.label}>צבע</Text>
      <ColorSwatches colors={PERSON_COLORS} value={form.color} onChange={(color) => onChange({ color })} />

      <Text style={styles.section}>פרטי קשר</Text>

      <Text style={styles.label}>אימייל</Text>
      <TextInput
        value={form.email}
        onChangeText={(email) => onChange({ email })}
        placeholder="email@example.com"
        placeholderTextColor={colors.textMuted}
        style={[styles.input, styles.ltr]}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
      />

      <Text style={styles.label}>טלפון</Text>
      <TextInput
        value={form.phone}
        onChangeText={(phone) => onChange({ phone })}
        placeholder="+972-50-000-0000"
        placeholderTextColor={colors.textMuted}
        style={[styles.input, styles.ltr]}
        keyboardType="phone-pad"
      />

      <Text style={styles.label}>LinkedIn</Text>
      <TextInput
        value={form.linkedin}
        onChangeText={(linkedin) => onChange({ linkedin })}
        placeholder="https://linkedin.com/in/..."
        placeholderTextColor={colors.textMuted}
        style={[styles.input, styles.ltr]}
        keyboardType="url"
        autoCapitalize="none"
        autoCorrect={false}
      />

      <Text style={styles.section}>ניהול קשר</Text>

      <TagListEditor
        label="תגיות"
        value={form.tags}
        suggestions={options.tags}
        placeholder="הוסף תגית"
        onChange={(tags) => onChange({ tags })}
      />

      <TagListEditor
        label="מומחיות"
        value={form.expertIn}
        suggestions={options.expertIn}
        placeholder="הוסף מומחיות"
        onChange={(expertIn) => onChange({ expertIn })}
      />

      <Text style={styles.label}>תדירות יעד</Text>
      <View style={styles.chips}>
        <Pressable
          onPress={() => onChange({ goal: '' })}
          style={[styles.chip, !form.goal && styles.chipActive]}
          accessibilityRole="button"
          accessibilityState={{ selected: !form.goal }}
        >
          <Text style={[styles.chipText, !form.goal && styles.chipTextActive]}>ללא</Text>
        </Pressable>
        {goals.map((goal) => {
          const active = form.goal === goal
          return (
            <Pressable
              key={goal}
              onPress={() => onChange({ goal: active ? '' : goal })}
              style={[styles.chip, active && styles.chipActive]}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>{goal}</Text>
            </Pressable>
          )
        })}
      </View>

      <Text style={styles.label}>תדירות (ימים)</Text>
      <TextInput
        value={form.contactFrequencyDays}
        onChangeText={(value) => onChange({ contactFrequencyDays: value.replace(/[^\d]/g, '') })}
        placeholder="30"
        placeholderTextColor={colors.textMuted}
        style={[styles.input, styles.ltr]}
        keyboardType="number-pad"
        maxLength={4}
      />

      <Text style={styles.label}>קשר אחרון</Text>
      <View style={styles.dateRow}>
        <Pressable
          onPress={() => setPickerOpen(true)}
          style={[styles.input, styles.dateField]}
          accessibilityRole="button"
          accessibilityLabel={form.lastContact ? `קשר אחרון ${shortDateLabel(form.lastContact)}` : 'בחר תאריך קשר אחרון'}
        >
          <Text style={[styles.dateText, !form.lastContact && styles.datePlaceholder]}>
            {form.lastContact ? shortDateLabel(form.lastContact) : 'בחר תאריך'}
          </Text>
        </Pressable>
        {form.lastContact ? (
          <Pressable
            onPress={() => onChange({ lastContact: '' })}
            style={styles.clearDate}
            accessibilityRole="button"
            accessibilityLabel="נקה תאריך"
          >
            <Text style={styles.clearDateText}>נקה תאריך</Text>
          </Pressable>
        ) : null}
      </View>
      {pickerOpen ? (
        <DateTimePicker
          value={parseDateInput(form.lastContact) ?? new Date()}
          mode="date"
          display={Platform.OS === 'ios' ? 'inline' : 'default'}
          maximumDate={new Date()}
          onChange={onPickDate}
          themeVariant="dark"
        />
      ) : null}
      {pickerOpen && Platform.OS === 'ios' ? (
        <Pressable
          onPress={() => setPickerOpen(false)}
          style={styles.pickerDone}
          accessibilityRole="button"
          accessibilityLabel="סיים בחירת תאריך"
        >
          <Text style={styles.pickerDoneText}>סיום</Text>
        </Pressable>
      ) : null}

      <Text style={styles.label}>הערות</Text>
      <TextInput
        value={form.notes}
        onChangeText={(notes) => onChange({ notes })}
        placeholder="הערות חופשיות..."
        placeholderTextColor={colors.textMuted}
        style={[styles.input, styles.multiline]}
        textAlign="right"
        multiline
      />
    </View>
  )
}

const styles = StyleSheet.create({
  section: {
    color: colors.textFaint,
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 20,
  },
  label: {
    color: colors.textFaint,
    fontSize: 13,
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 12,
    marginBottom: 6,
  },
  input: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: colors.text,
    fontSize: 16,
    minHeight: 48,
    writingDirection: 'rtl',
  },
  // Emails, phone numbers and URLs read left to right, but stay right-aligned in the RTL form.
  ltr: { writingDirection: 'ltr', textAlign: 'right' },
  multiline: { minHeight: 96, textAlignVertical: 'top' },
  chips: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8, marginVertical: 6 },
  chip: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
  },
  chipActive: { backgroundColor: colors.accent + '22', borderColor: colors.accent + '88' },
  chipText: { color: colors.textNav, fontSize: 13, writingDirection: 'rtl' },
  chipTextActive: { color: colors.accent, fontWeight: '600' },
  dateRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 12 },
  dateField: { flex: 1, justifyContent: 'center' },
  dateText: { color: colors.text, fontSize: 16, textAlign: 'right', writingDirection: 'rtl' },
  datePlaceholder: { color: colors.textMuted },
  clearDate: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  clearDateText: { color: colors.textNav, fontSize: 13, writingDirection: 'rtl' },
  pickerDone: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  pickerDoneText: { color: colors.accent, fontSize: 16, fontWeight: '600' },
})
