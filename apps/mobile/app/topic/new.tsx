import { useEffect, useMemo, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { useRouter } from 'expo-router'
import { FormSheetScaffold } from '../../components/FormSheetScaffold'
import { EntityPicker, type EntityOption } from '../../components/EntityPicker'
import { Text, TextInput } from '../../components/Text'
import { useAuth } from '../../lib/auth'
import { fetchPeople } from '../../lib/data'
import { createTopic, fetchSeriesOptions } from '../../lib/data-topics'
import { colors } from '../../lib/theme'

type Picked = { kind: 'person' | 'series'; id: string; name: string }

/**
 * Global quick add for "לדבר על": a line of text plus a person or a recurring meeting, from
 * anywhere. The topic then shows up on the next matching meeting. No agent involved.
 */
export default function NewTopicScreen() {
  const router = useRouter()
  const { token } = useAuth()
  const [body, setBody] = useState('')
  const [picked, setPicked] = useState<Picked | null>(null)
  const [options, setOptions] = useState<(EntityOption & { kind: 'person' | 'series' })[] | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!token) return
    let cancelled = false
    void Promise.all([fetchSeriesOptions(token).catch(() => []), fetchPeople(token).catch(() => [])]).then(
      ([series, people]) => {
        if (cancelled) return
        setOptions([
          ...series.map((s) => ({ id: s.id, name: s.title, subtitle: 'פגישה חוזרת', kind: 'series' as const })),
          ...people.map((p) => ({
            id: p.id,
            name: p.name,
            subtitle: [p.role, p.company].filter(Boolean).join(' · ') || 'אדם',
            kind: 'person' as const,
          })),
        ])
      },
    )
    return () => {
      cancelled = true
    }
  }, [token])

  const byKey = useMemo(() => new Map((options ?? []).map((o) => [o.id, o])), [options])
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
    <FormSheetScaffold title="נושא לפגישה" onSave={() => void save()} saving={saving} saveDisabled={!canSave}>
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

      <Text style={styles.label}>עם מי / באיזו פגישה חוזרת?</Text>
      {picked ? (
        <View style={styles.pickedRow}>
          <Text style={styles.pickedText}>
            {picked.kind === 'series' ? '🔁 ' : '👤 '}
            {picked.name}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel="בחר אחר" onPress={() => setPicked(null)} hitSlop={8}>
            <Text style={styles.link}>שנה</Text>
          </Pressable>
        </View>
      ) : (
        <EntityPicker
          options={options ?? []}
          loading={options === null}
          placeholder="חפשו אדם או פגישה חוזרת"
          emptyLabel="לא נמצא"
          onPick={(id) => {
            const o = byKey.get(id)
            if (o) setPicked({ kind: o.kind, id: o.id, name: o.name })
          }}
        />
      )}

      {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
    </FormSheetScaffold>
  )
}

const styles = StyleSheet.create({
  label: { color: colors.textMuted, fontSize: 13, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl', marginTop: 12, marginBottom: 6 },
  input: {
    minHeight: 48,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceHover,
    color: colors.text,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
  },
  pickedRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.accent,
    backgroundColor: colors.surfaceRaised,
    paddingHorizontal: 12,
  },
  pickedText: { color: colors.text, fontSize: 15, writingDirection: 'rtl' },
  link: { color: colors.accent, fontSize: 14 },
  error: { color: colors.error, fontSize: 13, marginTop: 10, textAlign: 'right', writingDirection: 'rtl' },
})
