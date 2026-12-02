import { useEffect, useState } from 'react'
import { Alert, Pressable, StyleSheet, View } from 'react-native'
import { Text, TextInput } from './Text'
import { mergePeople, searchPeople, type MobilePersonFull } from '../lib/data-people'
import { colors, radius } from '../lib/theme'

type Props = {
  token: string
  personId: string
  personName: string
  /** Called once this person was merged into `toId` and no longer exists. */
  onMerged: (toId: string) => void
}

/** Find another contact and fold this one into it (`people.merge`). */
export function PersonMergePanel({ token, personId, personName, onMerged }: Props) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<MobilePersonFull[]>([])
  const [searching, setSearching] = useState(false)
  const [merging, setMerging] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setResults([])
      setSearching(false)
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = setTimeout(() => {
      searchPeople(token, q)
        .then((rows) => {
          if (!cancelled) setResults(rows.filter((r) => r.id !== personId).slice(0, 8))
        })
        .catch(() => {
          if (!cancelled) setResults([])
        })
        .finally(() => {
          if (!cancelled) setSearching(false)
        })
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, token, personId])

  const merge = (target: MobilePersonFull) => {
    Alert.alert(
      'מיזוג אנשי קשר',
      `למזג את ${personName} לתוך ${target.name}? הפגישות, המשימות והקישורים יעברו, והכרטיס הזה יימחק.`,
      [
        { text: 'ביטול', style: 'cancel' },
        {
          text: 'מזג',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setMerging(true)
              setError(null)
              try {
                await mergePeople(token, personId, target.id)
                onMerged(target.id)
              } catch {
                setError('המיזוג נכשל. נסו שוב.')
              } finally {
                setMerging(false)
              }
            })()
          },
        },
      ],
    )
  }

  const hasQuery = query.trim().length > 0

  return (
    <View style={styles.wrap}>
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="חפש איש קשר למיזוג…"
        placeholderTextColor={colors.textMuted}
        style={styles.input}
        textAlign="right"
        autoCorrect={false}
        returnKeyType="search"
      />
      {hasQuery && searching && results.length === 0 ? <Text style={styles.hint}>מחפש…</Text> : null}
      {hasQuery && !searching && results.length === 0 ? <Text style={styles.hint}>לא נמצא איש קשר</Text> : null}
      {results.map((r) => (
        <View key={r.id} style={styles.row}>
          <View style={styles.body}>
            <Text style={styles.name} numberOfLines={1}>{r.name}</Text>
            {r.company || r.role ? (
              <Text style={styles.sub} numberOfLines={1}>{[r.role, r.company].filter(Boolean).join(' · ')}</Text>
            ) : null}
          </View>
          <Pressable
            onPress={() => merge(r)}
            disabled={merging}
            style={[styles.mergeBtn, merging && styles.btnDisabled]}
            accessibilityRole="button"
            accessibilityLabel={`מזג לתוך ${r.name}`}
          >
            <Text style={styles.mergeText}>{merging ? 'ממזג…' : 'מזג לכאן'}</Text>
          </Pressable>
        </View>
      ))}
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: {
    gap: 4,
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
  },
  row: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8, minHeight: 48 },
  body: { flex: 1 },
  name: { color: colors.text, fontSize: 14, textAlign: 'right', writingDirection: 'rtl' },
  sub: { color: colors.textMuted, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
  mergeBtn: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceRaised,
    justifyContent: 'center',
  },
  mergeText: { color: colors.text, fontSize: 13, writingDirection: 'rtl' },
  btnDisabled: { opacity: 0.5 },
  hint: { color: colors.textFaint, fontSize: 12, textAlign: 'right', writingDirection: 'rtl', paddingVertical: 8 },
  error: { color: colors.error, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
})
