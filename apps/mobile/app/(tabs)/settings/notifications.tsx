import { useFocusEffect } from 'expo-router'
import { useCallback, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { useBringFocusedFieldIntoView } from '../../../components/KeyboardSafe'
import { OptionPickerSheet } from '../../../components/OptionPickerSheet'
import { SectionHeader } from '../../../components/SectionHeader'
import { Text, TextInput } from '../../../components/Text'
import { ToggleRow } from '../../../components/ToggleRow'
import { useAuth } from '../../../lib/auth'
import {
  fetchHarnessPush,
  fetchNotificationSettings,
  resetNotificationDefaults,
  saveHarnessPush,
  saveNotificationPref,
  type HarnessPushSettings,
  type NotificationChannel,
  type NotificationPref,
  type NotificationSettings,
} from '../../../lib/data-settings'
import { normalizeTime, parseDailyMax, parseScheduleTimes } from '../../../lib/settings-format'
import { colors, radius } from '../../../lib/theme'

const CHANNEL_LABELS: Record<NotificationChannel, string> = {
  whatsapp: 'WhatsApp',
  push: 'פוש',
  telegram: 'Telegram',
}

const CATEGORY_TITLES: Record<string, string> = {
  cron: 'תדריכי מערכת',
  agent: 'סוכנים',
  whatsapp: 'WhatsApp והוגו',
}

// `hugo` shares the WhatsApp heading on the web, so both land in one group here.
const CATEGORY_GROUPS: { key: string; categories: string[] }[] = [
  { key: 'cron', categories: ['cron'] },
  { key: 'agent', categories: ['agent'] },
  { key: 'whatsapp', categories: ['whatsapp', 'hugo'] },
]

/** Copy of packages/types HARNESS_PUSH_SETTINGS_LABELS (not imported: Metro never resolves workspace packages). */
const HARNESS_LABELS = {
  title: 'שעות שקט לתובנות',
  description: 'בשעות האלה לא נשלחות התראות על תובנות. מה שהצטבר נשלח בריצה הראשונה אחרי סוף החלון.',
  quietStart: 'מתחיל',
  quietEnd: 'מסתיים',
  dailyMax: 'מקסימום התראות ביום',
  save: 'שמירה',
  saved: 'שעות השקט נשמרו',
}

type HarnessDraft = { quietStart: string; quietEnd: string; dailyMax: string }

export default function NotificationSettingsScreen() {
  const { token } = useAuth()
  const [data, setData] = useState<NotificationSettings | null>(null)
  const [harness, setHarness] = useState<HarnessPushSettings | null>(null)
  const [harnessDraft, setHarnessDraft] = useState<HarnessDraft | null>(null)
  const [harnessSaving, setHarnessSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  const [savingId, setSavingId] = useState<string | null>(null)
  const [resetting, setResetting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [timeDrafts, setTimeDrafts] = useState<Record<string, string>>({})
  const [triggerDrafts, setTriggerDrafts] = useState<Record<string, string>>({})
  const [agentPickerFor, setAgentPickerFor] = useState<string | null>(null)
  const hasLoadedOnce = useRef(false)
  const scrollRef = useRef<ScrollView>(null)
  useBringFocusedFieldIntoView(scrollRef)

  const load = useCallback(async () => {
    if (!token) return
    if (!hasLoadedOnce.current) setLoading(true)
    try {
      // Quiet hours are a separate setting; the list still shows if that one call fails.
      const [list, quiet] = await Promise.all([
        fetchNotificationSettings(token),
        fetchHarnessPush(token).catch(() => null),
      ])
      setData(list)
      setHarness(quiet)
      hasLoadedOnce.current = true
      setError(null)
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

  const items = data?.items ?? []
  const agents = data?.agents ?? []
  const agentNameById = new Map(agents.map((a) => [a.id, a.name]))

  const patchItem = (typeId: string, patch: Partial<NotificationPref>) => {
    setData((prev) =>
      prev ? { ...prev, items: prev.items.map((item) => (item.id === typeId ? { ...item, ...patch } : item)) } : prev,
    )
  }

  /** Optimistic save of one field; a failure reloads the server's truth. Returns whether it stuck. */
  const save = async (
    typeId: string,
    input: Omit<Parameters<typeof saveNotificationPref>[1], 'typeId'>,
    optimistic: Partial<NotificationPref>,
  ): Promise<boolean> => {
    if (!token) return false
    setSavingId(typeId)
    setError(null)
    setMessage(null)
    patchItem(typeId, optimistic)
    try {
      await saveNotificationPref(token, { typeId, ...input })
      return true
    } catch (err) {
      setError(`שגיאה: ${err instanceof Error ? err.message : 'שמירה נכשלה'}`)
      void load()
      return false
    } finally {
      setSavingId(null)
    }
  }

  const saveChannel = (item: NotificationPref, ch: NotificationChannel, value: boolean) =>
    void save(item.id, { channels: { [ch]: value } }, { channels: { ...item.channels, [ch]: value } })

  const dropDraft = (prev: Record<string, string>, typeId: string) => {
    const next = { ...prev }
    delete next[typeId]
    return next
  }

  const saveTimes = async (item: NotificationPref) => {
    const raw = timeDrafts[item.id]
    if (raw === undefined) return
    const { times, invalid } = parseScheduleTimes(raw)
    if (invalid.length > 0) {
      setError(`שגיאה: שעה לא תקינה — ${invalid.join(', ')} (פורמט HH:MM)`)
      return
    }
    const ok = await save(item.id, { scheduleTimes: times }, { scheduleTimes: times })
    if (ok) setTimeDrafts((prev) => dropDraft(prev, item.id))
  }

  const saveTrigger = async (item: NotificationPref) => {
    const raw = triggerDrafts[item.id]
    if (raw === undefined) return
    const value = raw.trim() || null
    const ok = await save(item.id, { triggerMessage: value }, { triggerMessage: value })
    if (ok) setTriggerDrafts((prev) => dropDraft(prev, item.id))
  }

  const confirmReset = () => {
    Alert.alert('לשחזר את כל ההתראות לברירת המחדל?', undefined, [
      { text: 'ביטול', style: 'cancel' },
      {
        text: 'שחזר',
        style: 'destructive',
        onPress: async () => {
          if (!token) return
          setResetting(true)
          setError(null)
          setMessage(null)
          try {
            await resetNotificationDefaults(token)
            setTimeDrafts({})
            setTriggerDrafts({})
            await load()
            setMessage('שוחזרו ברירות המחדל')
          } catch (err) {
            setError(`שגיאה: ${err instanceof Error ? err.message : 'השחזור נכשל'}`)
          } finally {
            setResetting(false)
          }
        },
      },
    ])
  }

  const harnessValue: HarnessDraft | null =
    harnessDraft ??
    (harness ? { quietStart: harness.quietStart, quietEnd: harness.quietEnd, dailyMax: String(harness.dailyMax) } : null)

  const onSaveHarness = async () => {
    if (!token || !harnessValue || harnessSaving) return
    const quietStart = normalizeTime(harnessValue.quietStart)
    const quietEnd = normalizeTime(harnessValue.quietEnd)
    const dailyMax = parseDailyMax(harnessValue.dailyMax)
    if (!quietStart || !quietEnd) {
      setError('שגיאה: שעה לא תקינה (פורמט HH:MM)')
      return
    }
    if (dailyMax === null) {
      setError('שגיאה: מקסימום התראות ביום הוא מספר בין 0 ל-20')
      return
    }
    setHarnessSaving(true)
    setError(null)
    setMessage(null)
    try {
      const next = { quietStart, quietEnd, dailyMax }
      await saveHarnessPush(token, next)
      setHarness(next)
      setHarnessDraft(null)
      setMessage(HARNESS_LABELS.saved)
    } catch (err) {
      setError(`שגיאה: ${err instanceof Error ? err.message : 'שמירה נכשלה'}`)
    } finally {
      setHarnessSaving(false)
    }
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    )
  }

  const grouped = CATEGORY_GROUPS.map((group) => ({
    key: group.key,
    title: CATEGORY_TITLES[group.key] ?? group.key,
    rows: items.filter((i) => group.categories.includes(i.category)),
  })).filter((g) => g.rows.length > 0)
  // A category this build does not know yet still gets its toggles.
  const known = new Set(CATEGORY_GROUPS.flatMap((g) => g.categories))
  const other = items.filter((i) => !known.has(i.category))
  if (other.length > 0) grouped.push({ key: 'other', title: 'אחר', rows: other })

  const pickerItem = agentPickerFor ? (items.find((i) => i.id === agentPickerFor) ?? null) : null
  // A type with defaultAgentId really does run that agent when nothing is chosen — it is not "no agent".
  const noAgentLabel = (item: NotificationPref) =>
    item.defaultAgentId
      ? `ברירת מחדל: ${agentNameById.get(item.defaultAgentId) ?? item.defaultAgentId}`
      : `תבנית מערכת (ללא סוכן)${
          item.suggestedAgentId ? ` — מומלץ: ${agentNameById.get(item.suggestedAgentId) ?? item.suggestedAgentId}` : ''
        }`

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.flex}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.intro}>
        כל סוגי ההתראות במקום אחד — הפעלה או כיבוי לכל ערוץ, ושעות לתדריכים היומיים.
      </Text>
      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      {message ? <Text style={styles.ok}>{message}</Text> : null}

      {harnessValue ? (
        <View>
          <SectionHeader title={HARNESS_LABELS.title} style={styles.section} />
          <View style={styles.card}>
            <Text style={styles.muted}>{HARNESS_LABELS.description}</Text>
            <View style={styles.harnessRow}>
              <View style={styles.harnessField}>
                <Text style={styles.fieldLabel}>{HARNESS_LABELS.quietStart}</Text>
                <TextInput
                  style={styles.input}
                  value={harnessValue.quietStart}
                  onChangeText={(quietStart) => setHarnessDraft({ ...harnessValue, quietStart })}
                  placeholder="22:00"
                  placeholderTextColor={colors.textFaint}
                  keyboardType="numbers-and-punctuation"
                  textAlign="center"
                  maxLength={5}
                  accessibilityLabel={`שעות שקט — ${HARNESS_LABELS.quietStart}`}
                />
              </View>
              <View style={styles.harnessField}>
                <Text style={styles.fieldLabel}>{HARNESS_LABELS.quietEnd}</Text>
                <TextInput
                  style={styles.input}
                  value={harnessValue.quietEnd}
                  onChangeText={(quietEnd) => setHarnessDraft({ ...harnessValue, quietEnd })}
                  placeholder="07:00"
                  placeholderTextColor={colors.textFaint}
                  keyboardType="numbers-and-punctuation"
                  textAlign="center"
                  maxLength={5}
                  accessibilityLabel={`שעות שקט — ${HARNESS_LABELS.quietEnd}`}
                />
              </View>
            </View>
            <Text style={styles.fieldLabel}>{HARNESS_LABELS.dailyMax}</Text>
            <View style={styles.harnessRow}>
              <TextInput
                style={[styles.input, styles.dailyMaxInput]}
                value={harnessValue.dailyMax}
                onChangeText={(dailyMax) => setHarnessDraft({ ...harnessValue, dailyMax })}
                keyboardType="number-pad"
                textAlign="center"
                maxLength={2}
                accessibilityLabel={HARNESS_LABELS.dailyMax}
              />
              <Pressable
                style={[styles.primaryBtn, (!harnessDraft || harnessSaving) && styles.disabled]}
                disabled={!harnessDraft || harnessSaving}
                onPress={() => void onSaveHarness()}
                accessibilityRole="button"
              >
                <Text style={styles.primaryBtnText}>{harnessSaving ? 'שומר…' : HARNESS_LABELS.save}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      ) : null}

      {grouped.map(({ key, title, rows }) => (
        <View key={key}>
          <SectionHeader title={title} style={styles.section} />
          <View style={styles.group}>
            {rows.map((item) => {
              const busy = savingId === item.id
              const savedTimes = (item.scheduleTimes ?? []).join(', ')
              const timeDraft = timeDrafts[item.id]
              const timeDirty = timeDraft !== undefined && timeDraft !== savedTimes
              const triggerDraft = triggerDrafts[item.id]
              const triggerDirty = triggerDraft !== undefined && triggerDraft.trim() !== (item.triggerMessage ?? '')
              return (
                <View key={item.id} style={styles.item}>
                  <ToggleRow
                    label={item.label}
                    description={item.description}
                    value={item.enabled}
                    disabled={busy}
                    onValueChange={(v) => void save(item.id, { enabled: v }, { enabled: v })}
                  />
                  {item.enabled
                    ? item.availableChannels.map((ch) => {
                        const connected = data?.channels?.[ch] !== false
                        return (
                          <ToggleRow
                            key={`${item.id}-${ch}`}
                            label={CHANNEL_LABELS[ch]}
                            description={connected ? undefined : `${CHANNEL_LABELS[ch]} לא מחובר`}
                            value={item.channels[ch]}
                            disabled={busy}
                            onValueChange={(v) => saveChannel(item, ch, v)}
                          />
                        )
                      })
                    : null}

                  {item.enabled && item.schedulable ? (
                    <View style={styles.subBlock}>
                      <Text style={styles.fieldLabel}>שעה</Text>
                      <View style={styles.inlineRow}>
                        <TextInput
                          style={[styles.input, styles.flexInput]}
                          value={timeDraft ?? savedTimes}
                          onChangeText={(value) => setTimeDrafts((prev) => ({ ...prev, [item.id]: value }))}
                          onSubmitEditing={() => void saveTimes(item)}
                          placeholder={item.defaultTime ?? '07:00'}
                          placeholderTextColor={colors.textFaint}
                          keyboardType="numbers-and-punctuation"
                          returnKeyType="done"
                          textAlign="center"
                          editable={!busy}
                          accessibilityLabel={`שעות עבור ${item.label}`}
                        />
                        {timeDirty ? (
                          <Pressable
                            style={[styles.primaryBtn, busy && styles.disabled]}
                            disabled={busy}
                            onPress={() => void saveTimes(item)}
                            accessibilityRole="button"
                            accessibilityLabel={`שמור שעות עבור ${item.label}`}
                          >
                            <Text style={styles.primaryBtnText}>שמור</Text>
                          </Pressable>
                        ) : null}
                      </View>
                      <Text style={styles.hint}>כמה שעות? הפרד בפסיק — למשל 07:00, 19:00</Text>
                    </View>
                  ) : null}

                  {item.enabled && item.routable ? (
                    <View style={styles.subBlock}>
                      <Text style={styles.fieldLabel}>סוכן מטפל</Text>
                      <Pressable
                        style={[styles.select, busy && styles.disabled]}
                        disabled={busy}
                        onPress={() => setAgentPickerFor(item.id)}
                        accessibilityRole="button"
                        accessibilityLabel={`סוכן מטפל עבור ${item.label}`}
                      >
                        <Text style={styles.selectText} numberOfLines={2}>
                          {item.agentId ? (agentNameById.get(item.agentId) ?? item.agentId) : noAgentLabel(item)}
                        </Text>
                        <Text style={styles.chevron}>▾</Text>
                      </Pressable>
                      {item.agentId ? (
                        <>
                          <Text style={styles.fieldLabel}>הוראות</Text>
                          <TextInput
                            style={[styles.input, styles.textarea]}
                            value={triggerDraft ?? item.triggerMessage ?? ''}
                            onChangeText={(value) => setTriggerDrafts((prev) => ({ ...prev, [item.id]: value }))}
                            placeholder="מה לבקש מהסוכן (ריק = ברירת מחדל)"
                            placeholderTextColor={colors.textFaint}
                            multiline
                            maxLength={4000}
                            textAlign="right"
                            textAlignVertical="top"
                            editable={!busy}
                            accessibilityLabel={`הוראות לסוכן עבור ${item.label}`}
                          />
                          {triggerDirty ? (
                            <Pressable
                              style={[styles.primaryBtn, styles.alignEnd, busy && styles.disabled]}
                              disabled={busy}
                              onPress={() => void saveTrigger(item)}
                              accessibilityRole="button"
                            >
                              <Text style={styles.primaryBtnText}>שמור הוראות</Text>
                            </Pressable>
                          ) : null}
                        </>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              )
            })}
          </View>
        </View>
      ))}

      <Pressable
        style={[styles.secondaryBtn, resetting && styles.disabled]}
        disabled={resetting}
        onPress={confirmReset}
        accessibilityRole="button"
      >
        <Text style={styles.secondaryBtnText}>{resetting ? 'משחזר…' : 'שחזר ברירות מחדל'}</Text>
      </Pressable>

      <OptionPickerSheet
        visible={pickerItem !== null}
        title="סוכן מטפל"
        options={agents.map((a) => ({ id: a.id, label: a.name }))}
        selected={pickerItem?.agentId ? [pickerItem.agentId] : []}
        noneLabel={pickerItem ? noAgentLabel(pickerItem) : undefined}
        onChange={(ids) => {
          if (!pickerItem) return
          const agentId = ids[0] ?? null
          if (agentId === (pickerItem.agentId ?? null)) return
          void save(pickerItem.id, { agentId }, { agentId })
        }}
        onClose={() => setAgentPickerFor(null)}
      />
    </ScrollView>
  )
}

const rtl = { textAlign: 'right' as const, writingDirection: 'rtl' as const }

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  content: { paddingBottom: 40 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  intro: { color: colors.textMuted, fontSize: 13, lineHeight: 19, paddingHorizontal: 16, paddingTop: 14, ...rtl },
  section: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 },
  group: {
    marginHorizontal: 12,
    marginBottom: 8,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
  },
  card: {
    marginHorizontal: 12,
    marginBottom: 8,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceCard,
    padding: 14,
    gap: 10,
  },
  item: { borderBottomWidth: 1, borderBottomColor: colors.border },
  subBlock: { backgroundColor: colors.surfaceCard, paddingHorizontal: 14, paddingVertical: 12, gap: 8 },
  fieldLabel: { color: colors.textFaint, fontSize: 12, fontWeight: '600', ...rtl },
  hint: { color: colors.textFaint, fontSize: 11, ...rtl },
  muted: { color: colors.textMuted, fontSize: 12, lineHeight: 18, ...rtl },
  inlineRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  harnessRow: { flexDirection: 'row-reverse', alignItems: 'flex-end', gap: 10 },
  harnessField: { flex: 1, gap: 6 },
  dailyMaxInput: { width: 96 },
  input: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 46,
    color: colors.text,
    fontSize: 16,
  },
  flexInput: { flex: 1 },
  textarea: { minHeight: 84 },
  select: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minHeight: 46,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
  },
  selectText: { flex: 1, color: colors.text, fontSize: 14, ...rtl },
  chevron: { color: colors.textFaint, fontSize: 14 },
  primaryBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.button,
    minHeight: 46,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { color: colors.bg, fontSize: 14, fontWeight: '700', writingDirection: 'rtl' },
  alignEnd: { alignSelf: 'flex-end' },
  secondaryBtn: {
    marginHorizontal: 12,
    marginTop: 16,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.button,
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: { color: colors.text, fontSize: 14, fontWeight: '600', writingDirection: 'rtl' },
  disabled: { opacity: 0.5 },
  error: { color: colors.error, textAlign: 'center', paddingHorizontal: 16, paddingTop: 12, writingDirection: 'rtl' },
  ok: { color: colors.success, textAlign: 'center', paddingHorizontal: 16, paddingTop: 12, writingDirection: 'rtl' },
})
