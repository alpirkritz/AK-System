import { useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { Text, TextInput } from './Text'
import { quickAddWaiting, type QuickAddDirection } from '../lib/data-people'
import { colors, radius } from '../lib/theme'

type Props = {
  token: string
  personId: string
  /** Called after a task or commitment was saved, so the lists can reload. */
  onAdded: () => void
}

const DIRECTIONS: { value: QuickAddDirection; label: string }[] = [
  { value: 'iOwe', label: 'אני חייב/ת' },
  { value: 'theyOwe', label: 'חייב/ת לי' },
]

/** One-line capture from the person card: a task in either direction, or their commitment. */
export function PersonQuickAdd({ token, personId, onAdded }: Props) {
  const [adding, setAdding] = useState<null | 'task' | 'commitment'>(null)
  const [title, setTitle] = useState('')
  const [direction, setDirection] = useState<QuickAddDirection>('iOwe')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const open = (kind: 'task' | 'commitment') => {
    setAdding(kind)
    setTitle('')
    setError(null)
    // The server accepts a commitment only from their side.
    setDirection(kind === 'commitment' ? 'theyOwe' : 'iOwe')
  }

  const submit = async () => {
    const value = title.trim()
    if (!value || saving || !adding) return
    setSaving(true)
    setError(null)
    try {
      await quickAddWaiting(token, {
        personId,
        title: value,
        direction: adding === 'commitment' ? 'theyOwe' : direction,
        as: adding,
      })
      setTitle('')
      onAdded()
    } catch {
      setError('לא הצלחנו לשמור. נסו שוב.')
    } finally {
      setSaving(false)
    }
  }

  if (!adding) {
    return (
      <View style={styles.buttons}>
        <Pressable onPress={() => open('task')} style={styles.ghostBtn} accessibilityRole="button">
          <Text style={styles.ghostText}>+ משימה</Text>
        </Pressable>
        <Pressable onPress={() => open('commitment')} style={styles.ghostBtn} accessibilityRole="button">
          <Text style={styles.ghostText}>+ התחייבות</Text>
        </Pressable>
      </View>
    )
  }

  return (
    <View style={styles.wrap}>
      {adding === 'task' ? (
        <View style={styles.directions} accessibilityRole="radiogroup" accessibilityLabel="כיוון">
          {DIRECTIONS.map((d) => {
            const active = direction === d.value
            return (
              <Pressable
                key={d.value}
                onPress={() => setDirection(d.value)}
                style={[styles.chip, active && styles.chipActive]}
                accessibilityRole="radio"
                accessibilityState={{ checked: active }}
              >
                <Text style={[styles.chipText, active && styles.chipTextActive]}>{d.label}</Text>
              </Pressable>
            )
          })}
        </View>
      ) : null}
      <View style={styles.inputRow}>
        <TextInput
          value={title}
          onChangeText={setTitle}
          onSubmitEditing={() => void submit()}
          placeholder={adding === 'commitment' ? 'מה הוא/היא התחייב/ה?' : 'מה צריך לעשות?'}
          placeholderTextColor={colors.textMuted}
          accessibilityLabel={adding === 'commitment' ? 'תוכן ההתחייבות' : 'כותרת המשימה'}
          style={styles.input}
          textAlign="right"
          returnKeyType="done"
          submitBehavior="submit"
          autoFocus
        />
        <Pressable
          onPress={() => void submit()}
          disabled={!title.trim() || saving}
          style={[styles.primaryBtn, (!title.trim() || saving) && styles.btnDisabled]}
          accessibilityRole="button"
        >
          <Text style={styles.primaryText}>{saving ? 'שומר…' : 'הוסף'}</Text>
        </Pressable>
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Pressable onPress={() => setAdding(null)} style={styles.closeHit} accessibilityRole="button">
        <Text style={styles.closeText}>סגור</Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  buttons: { flexDirection: 'row-reverse', gap: 8 },
  ghostBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ghostText: { color: colors.text, fontSize: 14, writingDirection: 'rtl' },
  directions: { flexDirection: 'row-reverse', gap: 8 },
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
  inputRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  input: {
    flex: 1,
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 44,
    color: colors.text,
    fontSize: 15,
    writingDirection: 'rtl',
  },
  primaryBtn: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: radius.button,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryText: { color: colors.bg, fontSize: 14, fontWeight: '700', writingDirection: 'rtl' },
  btnDisabled: { opacity: 0.45 },
  error: { color: colors.error, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
  closeHit: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-end' },
  closeText: { color: colors.textNav, fontSize: 13, writingDirection: 'rtl' },
})
