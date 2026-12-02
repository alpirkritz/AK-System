import { useMemo, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { Text, TextInput } from './Text'
import { colors, radius } from '../lib/theme'

export type EntityOption = {
  id: string
  name: string
  subtitle?: string | null
  color?: string | null
}

type Props = {
  options: EntityOption[]
  placeholder: string
  emptyLabel: string
  /** Shown while `options` is still loading. */
  loading?: boolean
  disabled?: boolean
  onPick: (id: string) => void
  /** Rows shown at once; the search narrows the rest. */
  limit?: number
}

/**
 * Inline "search and add" list, the phone counterpart of the web SearchableAddSelect.
 * Rendered in the page flow (not a modal) so the surrounding scroll view keeps it above the keyboard.
 */
export function EntityPicker({
  options,
  placeholder,
  emptyLabel,
  loading = false,
  disabled = false,
  onPick,
  limit = 8,
}: Props) {
  const [query, setQuery] = useState('')

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return options
    return options.filter(
      (o) => o.name.toLowerCase().includes(q) || (o.subtitle ?? '').toLowerCase().includes(q),
    )
  }, [options, query])
  const shown = matches.slice(0, limit)

  return (
    <View style={styles.wrap}>
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        style={styles.input}
        textAlign="right"
        autoCorrect={false}
        returnKeyType="search"
      />
      {loading ? (
        <Text style={styles.hint}>טוען…</Text>
      ) : shown.length === 0 ? (
        <Text style={styles.hint}>{emptyLabel}</Text>
      ) : (
        shown.map((option) => (
          <Pressable
            key={option.id}
            onPress={() => onPick(option.id)}
            disabled={disabled}
            style={({ pressed }) => [styles.row, (pressed || disabled) && styles.rowDim]}
            accessibilityRole="button"
            accessibilityLabel={`הוסף את ${option.name}`}
          >
            <View style={[styles.dot, { backgroundColor: option.color ?? colors.accent }]} />
            <View style={styles.body}>
              <Text style={styles.name} numberOfLines={1}>{option.name}</Text>
              {option.subtitle ? (
                <Text style={styles.subtitle} numberOfLines={1}>{option.subtitle}</Text>
              ) : null}
            </View>
            <Text style={styles.add}>+</Text>
          </Pressable>
        ))
      )}
      {!loading && matches.length > shown.length ? (
        <Text style={styles.hint}>עוד {matches.length - shown.length} · הקלד כדי לצמצם</Text>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: {
    gap: 2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.card,
    padding: 8,
    backgroundColor: colors.surface,
  },
  input: {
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
    marginBottom: 4,
  },
  row: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 4,
  },
  rowDim: { opacity: 0.6 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  body: { flex: 1 },
  name: { color: colors.text, fontSize: 14, textAlign: 'right', writingDirection: 'rtl' },
  subtitle: { color: colors.textMuted, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
  add: { color: colors.accent, fontSize: 20, fontWeight: '600', width: 24, textAlign: 'center' },
  hint: {
    color: colors.textFaint,
    fontSize: 12,
    textAlign: 'right',
    writingDirection: 'rtl',
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
})
