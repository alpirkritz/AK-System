import { useEffect, useMemo, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { useRouter } from 'expo-router'
import { CalendarClock, Search, User } from 'lucide-react-native'
import { FormSheetScaffold } from '../../components/FormSheetScaffold'
import { Text, TextInput } from '../../components/Text'
import { useAuth } from '../../lib/auth'
import { fetchPeople } from '../../lib/data'
import { createTopic, fetchSeriesOptions } from '../../lib/data-topics'
import { colors, radius } from '../../lib/theme'

type Kind = 'series' | 'person'
type Option = { kind: Kind; id: string; name: string; subtitle: string; sortKey: string }
type Filter = 'all' | Kind

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'הכל' },
  { id: 'series', label: 'פגישות חוזרות' },
  { id: 'person', label: 'אנשים' },
]
const CADENCE_HE: Record<string, string> = { weekly: 'שבועית', biweekly: 'דו-שבועית', monthly: 'חודשית', daily: 'יומית' }
const SHOWN = 12

function shortDate(iso: string): string {
  return new Date(iso + 'T00:00:00').toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' })
}

/**
 * Global "לדבר על" capture, opened from the small button next to the + (new task).
 * A topic line plus one search box that finds people and recurring meetings together.
 */
export default function NewTopicScreen() {
  const router = useRouter()
  const { token } = useAuth()
  const [body, setBody] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [picked, setPicked] = useState<Option | null>(null)
  const [options, setOptions] = useState<Option[] | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!token) return
    let cancelled = false
    void Promise.all([fetchSeriesOptions(token).catch(() => []), fetchPeople(token).catch(() => [])]).then(
      ([series, people]) => {
        if (cancelled) return
        // Recurring meetings first, soonest next occurrence on top; then people.
        const s: Option[] = series.map((x) => ({
          kind: 'series',
          id: x.id,
          name: x.title,
          subtitle: [x.cadence ? CADENCE_HE[x.cadence] ?? x.cadence : null, x.nextDate ? `הבאה ${shortDate(x.nextDate)}` : 'אין מופע קרוב']
            .filter(Boolean)
            .join(' · '),
          sortKey: x.nextDate ? `0${x.nextDate}` : '1',
        }))
        s.sort((a, b) => a.sortKey.localeCompare(b.sortKey) || a.name.localeCompare(b.name, 'he'))
        const p: Option[] = people.map((x) => ({
          kind: 'person',
          id: x.id,
          name: x.name,
          subtitle: [x.role, x.company].filter(Boolean).join(' · ') || 'אדם',
          sortKey: x.name,
        }))
        setOptions([...s, ...p])
      },
    )
    return () => {
      cancelled = true
    }
  }, [token])

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (options ?? [])
      .filter((o) => filter === 'all' || o.kind === filter)
      .filter((o) => !q || o.name.toLowerCase().includes(q) || o.subtitle.toLowerCase().includes(q))
  }, [options, filter, query])

  const canSave = Boolean(body.trim() && picked)

  const save = async () => {
    if (!token || !picked || !body.trim() || saving) return
    setSaving(true)
    setError(null)
    try {
      await createTopic(token, {
        body: body.trim(),
        ...(picked.kind === 'person' ? { personId: picked.id } : { seriesId: picked.id }),
      })
      router.back()
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'לא הצלחנו לשמור. נסו שוב.')
      setSaving(false)
    }
  }

  return (
    <FormSheetScaffold title="נושא לפגישה הבאה" onSave={() => void save()} saving={saving} saveDisabled={!canSave}>
      <Text style={styles.hint}>יופיע בעמוד הפגישה הבאה עם האדם, או בסדרה החוזרת.</Text>

      <Text style={styles.label}>מה רוצים להעלות?</Text>
      <TextInput
        value={body}
        onChangeText={setBody}
        placeholder="למשל: לשאול על התמחור"
        placeholderTextColor={colors.textMuted}
        accessibilityLabel="נושא"
        style={styles.input}
        textAlign="right"
        maxLength={500}
        autoFocus
        multiline
      />

      <Text style={styles.label}>עם מי, או באיזו פגישה חוזרת?</Text>
      {picked ? (
        <View style={styles.pickedRow}>
          <View style={[styles.iconBubble, picked.kind === 'series' ? styles.bubbleSeries : styles.bubblePerson]}>
            {picked.kind === 'series' ? (
              <CalendarClock size={16} color={colors.accent} />
            ) : (
              <User size={16} color={colors.info} />
            )}
          </View>
          <View style={styles.flex}>
            <Text style={styles.name} numberOfLines={1}>{picked.name}</Text>
            <Text style={styles.subtitle} numberOfLines={1}>{picked.subtitle}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="בחר אחר" onPress={() => setPicked(null)} hitSlop={8}>
            <Text style={styles.link}>שנה</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.picker}>
          <View style={styles.searchBox}>
            <Search size={18} color={colors.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="חיפוש לפי שם אדם או פגישה"
              placeholderTextColor={colors.textMuted}
              accessibilityLabel="חיפוש אדם או פגישה חוזרת"
              style={styles.searchInput}
              textAlign="right"
              autoCorrect={false}
              returnKeyType="search"
            />
          </View>
          <View style={styles.chips}>
            {FILTERS.map((f) => (
              <Pressable
                key={f.id}
                accessibilityRole="tab"
                accessibilityState={{ selected: filter === f.id }}
                onPress={() => setFilter(f.id)}
                style={[styles.chip, filter === f.id && styles.chipActive]}
              >
                <Text style={[styles.chipText, filter === f.id && styles.chipTextActive]}>{f.label}</Text>
              </Pressable>
            ))}
          </View>

          {options === null ? (
            <Text style={styles.hint}>טוען…</Text>
          ) : matches.length === 0 ? (
            <Text style={styles.hint}>לא נמצאו תוצאות{query ? ` ל"${query}"` : ''}.</Text>
          ) : (
            matches.slice(0, SHOWN).map((o) => (
              <Pressable
                key={`${o.kind}:${o.id}`}
                accessibilityRole="button"
                accessibilityLabel={`בחר ${o.name}`}
                onPress={() => setPicked(o)}
                style={({ pressed }) => [styles.resultRow, pressed && styles.resultPressed]}
              >
                <View style={[styles.iconBubble, o.kind === 'series' ? styles.bubbleSeries : styles.bubblePerson]}>
                  {o.kind === 'series' ? (
                    <CalendarClock size={16} color={colors.accent} />
                  ) : (
                    <User size={16} color={colors.info} />
                  )}
                </View>
                <View style={styles.flex}>
                  <Text style={styles.name} numberOfLines={1}>{o.name}</Text>
                  <Text style={styles.subtitle} numberOfLines={1}>{o.subtitle}</Text>
                </View>
              </Pressable>
            ))
          )}
          {options !== null && matches.length > SHOWN ? (
            <Text style={styles.hint}>עוד {matches.length - SHOWN} · הקלידו כדי לצמצם</Text>
          ) : null}
        </View>
      )}

      {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
    </FormSheetScaffold>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  hint: { color: colors.textFaint, fontSize: 12, textAlign: 'right', writingDirection: 'rtl', paddingVertical: 4 },
  label: { color: colors.textMuted, fontSize: 13, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl', marginTop: 14, marginBottom: 6 },
  input: {
    minHeight: 48,
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceHover,
    color: colors.text,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
  },
  picker: { gap: 10 },
  searchBox: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    minHeight: 48,
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceHover,
    paddingHorizontal: 12,
  },
  searchInput: { flex: 1, color: colors.text, fontSize: 16, paddingVertical: 10, writingDirection: 'rtl' },
  chips: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 6 },
  chip: { borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7 },
  chipActive: { borderColor: colors.accent, backgroundColor: colors.surfaceRaised },
  chipText: { color: colors.textMuted, fontSize: 13, writingDirection: 'rtl' },
  chipTextActive: { color: colors.accent },
  resultRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 12,
    minHeight: 54,
    borderRadius: radius.input,
    paddingHorizontal: 8,
  },
  resultPressed: { backgroundColor: colors.surfaceRaised },
  iconBubble: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  bubbleSeries: { backgroundColor: 'rgba(45,212,191,0.15)' },
  bubblePerson: { backgroundColor: 'rgba(56,189,248,0.15)' },
  name: { color: colors.text, fontSize: 15, textAlign: 'right', writingDirection: 'rtl' },
  subtitle: { color: colors.textMuted, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
  pickedRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 12,
    minHeight: 56,
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: colors.accent,
    backgroundColor: colors.surfaceRaised,
    paddingHorizontal: 12,
  },
  link: { color: colors.accent, fontSize: 14, writingDirection: 'rtl' },
  error: { color: colors.error, fontSize: 13, marginTop: 10, textAlign: 'right', writingDirection: 'rtl' },
})
