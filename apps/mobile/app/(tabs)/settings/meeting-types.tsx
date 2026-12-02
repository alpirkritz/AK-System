import { useFocusEffect } from 'expo-router'
import { useCallback, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { Field, FormModal } from '../../../components/SheetForm'
import { useBringFocusedFieldIntoView } from '../../../components/KeyboardSafe'
import { Text, TextInput } from '../../../components/Text'
import { useAuth } from '../../../lib/auth'
import {
  createMeetingType,
  deleteMeetingType,
  fetchMeetingTypes,
  type MobileMeetingType,
} from '../../../lib/data'
import { saveMeetingType } from '../../../lib/data-settings'
import { MEETING_TYPE_COLORS } from '../../../lib/settings-format'
import { colors, radius } from '../../../lib/theme'

const DEFAULT_COLOR = MEETING_TYPE_COLORS[0]

function ColorPicker({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  // A colour saved from elsewhere stays selectable instead of silently snapping to the palette.
  const choices = MEETING_TYPE_COLORS.includes(value) ? MEETING_TYPE_COLORS : [value, ...MEETING_TYPE_COLORS]
  return (
    <View style={styles.colorRow}>
      {choices.map((c) => (
        <Pressable
          key={c}
          onPress={() => onChange(c)}
          accessibilityRole="radio"
          accessibilityState={{ checked: value === c }}
          accessibilityLabel={`בחר צבע ${c}`}
          style={styles.colorHit}
        >
          <View style={[styles.colorSwatch, { backgroundColor: c }, value === c && styles.colorSwatchOn]} />
        </Pressable>
      ))}
    </View>
  )
}

export default function MeetingTypesSettingsScreen() {
  const { token } = useAuth()
  const [rows, setRows] = useState<MobileMeetingType[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [newName, setNewName] = useState('')
  const [newColor, setNewColor] = useState(DEFAULT_COLOR)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<MobileMeetingType | null>(null)
  const hasLoadedOnce = useRef(false)
  const scrollRef = useRef<ScrollView>(null)
  useBringFocusedFieldIntoView(scrollRef)

  const load = useCallback(async () => {
    if (!token) return
    if (!hasLoadedOnce.current) setLoading(true)
    setError(null)
    try {
      setRows(await fetchMeetingTypes(token))
      hasLoadedOnce.current = true
    } catch (err) {
      setError(err instanceof Error ? err.message : 'טעינה נכשלה')
    } finally {
      setLoading(false)
    }
  }, [token])

  useFocusEffect(
    useCallback(() => {
      if (!token) return
      void load()
    }, [token, load]),
  )

  const onCreate = async () => {
    const name = newName.trim()
    if (!token || !name || busy) return
    setBusy(true)
    setError(null)
    try {
      await createMeetingType(token, { name, color: newColor })
      setNewName('')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'יצירה נכשלה')
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    )
  }

  return (
    <>
      <ScrollView
        ref={scrollRef}
        style={styles.flex}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {error ? (
          <Text style={styles.error} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}

        <View style={styles.group}>
          {rows.length === 0 ? (
            <Text style={styles.empty}>אין סוגי פגישות</Text>
          ) : (
            rows.map((mt) => (
              <Pressable
                key={mt.id}
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                onPress={() => setEditing(mt)}
                accessibilityRole="button"
                accessibilityLabel={`ערוך את ${mt.name}`}
              >
                <View style={[styles.dot, { backgroundColor: mt.color ?? DEFAULT_COLOR }]} />
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {mt.name}
                </Text>
                <Text style={styles.chevron}>‹</Text>
              </Pressable>
            ))
          )}
        </View>

        <View style={styles.createBox}>
          <View style={styles.createRow}>
            <TextInput
              style={styles.input}
              value={newName}
              onChangeText={setNewName}
              placeholder="שם סוג חדש"
              placeholderTextColor={colors.textFaint}
              textAlign="right"
              editable={!busy}
              onSubmitEditing={() => void onCreate()}
              returnKeyType="done"
            />
            <Pressable
              style={[styles.addBtn, (!newName.trim() || busy) && styles.addBtnDisabled]}
              onPress={() => void onCreate()}
              disabled={!newName.trim() || busy}
              accessibilityRole="button"
            >
              <Text style={styles.addBtnText}>הוסף</Text>
            </Pressable>
          </View>
          <ColorPicker value={newColor} onChange={setNewColor} />
        </View>
        <Text style={styles.hint}>לחיצה על סוג פותחת עריכה: שם וצבע, או מחיקה.</Text>
      </ScrollView>

      {editing && token ? (
        <MeetingTypeEditor
          key={editing.id}
          token={token}
          type={editing}
          onClose={() => setEditing(null)}
          onChanged={() => {
            setEditing(null)
            void load()
          }}
        />
      ) : null}
    </>
  )
}

function MeetingTypeEditor({
  token,
  type,
  onClose,
  onChanged,
}: {
  token: string
  type: MobileMeetingType
  onClose: () => void
  onChanged: () => void
}) {
  const [name, setName] = useState(type.name)
  const [color, setColor] = useState(type.color ?? DEFAULT_COLOR)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const scrollRef = useRef<ScrollView>(null)

  const dirty = name.trim() !== type.name || color !== (type.color ?? DEFAULT_COLOR)

  const save = async () => {
    const trimmed = name.trim()
    if (saving) return
    if (!trimmed) {
      setError('יש להזין שם')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await saveMeetingType(token, { id: type.id, name: trimmed, color })
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'השמירה נכשלה')
    } finally {
      setSaving(false)
    }
  }

  const confirmDelete = () => {
    Alert.alert('למחוק סוג פגישה?', `${type.name}\nפגישות מהסוג הזה יישארו, בלי סוג.`, [
      { text: 'ביטול', style: 'cancel' },
      {
        text: 'מחק',
        style: 'destructive',
        onPress: async () => {
          setSaving(true)
          setError(null)
          try {
            await deleteMeetingType(token, type.id)
            onChanged()
          } catch (err) {
            setError(err instanceof Error ? err.message : 'מחיקה נכשלה')
          } finally {
            setSaving(false)
          }
        },
      },
    ])
  }

  return (
    <FormModal
      visible
      title="עריכת סוג פגישה"
      onClose={onClose}
      scrollRef={scrollRef}
      footer={
        <>
          {error ? (
            <Text style={styles.errorRight} accessibilityRole="alert">
              {error}
            </Text>
          ) : null}
          <View style={styles.footerRow}>
            <Pressable
              style={[styles.saveBtn, (saving || !dirty) && styles.addBtnDisabled]}
              disabled={saving || !dirty}
              onPress={() => void save()}
              accessibilityRole="button"
            >
              <Text style={styles.addBtnText}>{saving ? 'שומר...' : 'שמור'}</Text>
            </Pressable>
            <Pressable
              style={[styles.dangerBtn, saving && styles.addBtnDisabled]}
              disabled={saving}
              onPress={confirmDelete}
              accessibilityRole="button"
              accessibilityLabel={`מחק את ${type.name}`}
            >
              <Text style={styles.dangerBtnText}>מחק</Text>
            </Pressable>
          </View>
        </>
      }
    >
      <Field label="שם">
        <TextInput
          style={styles.fieldInput}
          value={name}
          onChangeText={setName}
          placeholder="שם סוג הפגישה"
          placeholderTextColor={colors.textFaint}
          textAlign="right"
        />
      </Field>
      <Field label="צבע">
        <ColorPicker value={color} onChange={setColor} />
      </Field>
    </FormModal>
  )
}

const rtl = { textAlign: 'right' as const, writingDirection: 'rtl' as const }

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 16, paddingBottom: 32, gap: 16 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  group: {
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
  },
  row: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 12,
    minHeight: 54,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: colors.surfaceCard,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  pressed: { opacity: 0.75 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  rowTitle: { flex: 1, color: colors.text, fontSize: 16, fontWeight: '500', ...rtl },
  chevron: { color: colors.textMuted, fontSize: 22, paddingHorizontal: 4 },
  empty: {
    color: colors.textMuted,
    textAlign: 'center',
    padding: 24,
    writingDirection: 'rtl',
  },
  createBox: { gap: 8 },
  createRow: { flexDirection: 'row-reverse', gap: 8, alignItems: 'center' },
  input: {
    flex: 1,
    minHeight: 48,
    backgroundColor: colors.surfaceHover,
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
    color: colors.text,
    fontSize: 16,
  },
  fieldInput: {
    minHeight: 46,
    backgroundColor: colors.surfaceHover,
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 16,
  },
  addBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.button,
    paddingHorizontal: 18,
    minHeight: 48,
    justifyContent: 'center',
  },
  addBtnDisabled: { opacity: 0.4 },
  addBtnText: { color: colors.bg, fontWeight: '700', fontSize: 15, writingDirection: 'rtl' },
  footerRow: { flexDirection: 'row-reverse', gap: 8 },
  saveBtn: {
    flex: 1,
    backgroundColor: colors.accent,
    borderRadius: radius.button,
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerBtn: {
    backgroundColor: colors.danger,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
    borderRadius: radius.button,
    minHeight: 46,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerBtnText: { color: colors.dangerText, fontWeight: '600', fontSize: 15, writingDirection: 'rtl' },
  colorRow: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 4 },
  colorHit: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  colorSwatch: { width: 28, height: 28, borderRadius: 14, borderWidth: 2, borderColor: 'transparent' },
  colorSwatchOn: { borderColor: colors.text },
  hint: { color: colors.textMuted, fontSize: 12, ...rtl },
  error: { color: colors.error, textAlign: 'center', writingDirection: 'rtl' },
  errorRight: { color: colors.error, fontSize: 13, ...rtl },
})
