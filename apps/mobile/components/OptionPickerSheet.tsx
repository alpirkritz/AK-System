import { useMemo, useState } from 'react'
import { FlatList, Modal, Pressable, StyleSheet, View } from 'react-native'
import { Check } from 'lucide-react-native'
import { KeyboardSafe } from './KeyboardSafe'
import { Text, TextInput } from './Text'
import { colors, radius } from '../lib/theme'

export type PickerOption = { id: string; label: string; meta?: string | null }

type Props = {
  visible: boolean
  title: string
  options: PickerOption[]
  /** Selected ids. Single-select passes zero or one. */
  selected: string[]
  /** Multi-select keeps the sheet open and toggles; single-select closes on pick. */
  multiple?: boolean
  /** Label of the "nothing" row in single-select; omit to hide it. */
  noneLabel?: string
  searchPlaceholder?: string
  emptyText?: string
  onChange: (ids: string[]) => void
  onClose: () => void
}

/**
 * Searchable bottom-sheet picker (project, meeting, people…). The phone
 * counterpart of the web's `.select` / searchable multi-select.
 */
export function OptionPickerSheet({
  visible,
  title,
  options,
  selected,
  multiple = false,
  noneLabel,
  searchPlaceholder = 'חיפוש…',
  emptyText = 'לא נמצאו תוצאות',
  onChange,
  onClose,
}: Props) {
  const [search, setSearch] = useState('')

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return options
    return options.filter(
      (o) => o.label.toLowerCase().includes(q) || (o.meta ?? '').toLowerCase().includes(q),
    )
  }, [options, search])

  const close = () => {
    setSearch('')
    onClose()
  }

  const pick = (id: string | null) => {
    if (!multiple) {
      onChange(id ? [id] : [])
      close()
      return
    }
    if (!id) return
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id])
  }

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={close}>
      <KeyboardSafe style={styles.fill}>
        <Pressable style={styles.overlay} onPress={close} accessibilityLabel="סגור">
          <Pressable style={styles.card} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.title}>{title}</Text>
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder={searchPlaceholder}
              placeholderTextColor={colors.textFaint}
              style={styles.search}
              textAlign="right"
              accessibilityLabel={searchPlaceholder}
            />
            {!multiple && noneLabel ? (
              <Pressable
                onPress={() => pick(null)}
                style={styles.row}
                accessibilityRole="button"
                accessibilityState={{ selected: selected.length === 0 }}
              >
                <Text style={[styles.label, styles.labelMuted]}>{noneLabel}</Text>
              </Pressable>
            ) : null}
            <FlatList
              data={filtered}
              keyExtractor={(o) => o.id}
              keyboardShouldPersistTaps="handled"
              style={styles.list}
              ListEmptyComponent={<Text style={styles.empty}>{emptyText}</Text>}
              renderItem={({ item }) => {
                const active = selected.includes(item.id)
                return (
                  <Pressable
                    onPress={() => pick(item.id)}
                    style={styles.row}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <View style={styles.rowText}>
                      <Text style={[styles.label, active && styles.labelActive]} numberOfLines={1}>
                        {item.label}
                      </Text>
                      {item.meta ? (
                        <Text style={styles.meta} numberOfLines={1}>
                          {item.meta}
                        </Text>
                      ) : null}
                    </View>
                    {active ? <Check size={18} strokeWidth={2.5} color={colors.accent} /> : null}
                  </Pressable>
                )
              }}
            />
            <Pressable
              onPress={close}
              style={styles.close}
              accessibilityRole="button"
              accessibilityLabel={multiple ? 'סיום' : 'סגור'}
            >
              <Text style={styles.closeText}>{multiple ? 'סיום' : 'סגור'}</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </KeyboardSafe>
    </Modal>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' },
  card: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 20,
    paddingBottom: 28,
    gap: 10,
    maxHeight: '80%',
  },
  title: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  search: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 16,
    minHeight: 46,
    writingDirection: 'rtl',
  },
  list: { flexGrow: 0 },
  row: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    minHeight: 48,
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowText: { flex: 1, flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  label: {
    color: colors.text,
    fontSize: 15,
    textAlign: 'right',
    writingDirection: 'rtl',
    flexShrink: 1,
  },
  labelActive: { color: colors.accent, fontWeight: '600' },
  labelMuted: { color: colors.textMuted },
  meta: { color: colors.textFaint, fontSize: 12, writingDirection: 'rtl', flexShrink: 1 },
  empty: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'right',
    writingDirection: 'rtl',
    paddingVertical: 12,
  },
  close: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  closeText: { color: colors.accent, fontSize: 16, fontWeight: '600' },
})
