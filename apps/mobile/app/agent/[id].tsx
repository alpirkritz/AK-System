import { useLocalSearchParams } from 'expo-router'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
} from 'react-native'
import { Text, TextInput } from '../../components/Text'
import { FilterChips } from '../../components/FilterChips'
import { FormSheetScaffold } from '../../components/FormSheetScaffold'
import { ToggleRow } from '../../components/ToggleRow'
import { useAuth } from '../../lib/auth'
import {
  fetchAgentConfigs,
  runAgent,
  setAgentDisplayName,
  setAgentEventSubscription,
  type MobileRoutableEvent,
} from '../../lib/data'
import {
  CALENDAR_OPTIMIZER_AGENT_ID,
  fetchAgentDocs,
  saveAgentDoc,
  saveAgentSchedule,
  type AgentConfigFull,
  type AgentDocs,
} from '../../lib/data-settings'
import { normalizeTime, offsetsForTimes, sameOffsets, sortTimes } from '../../lib/settings-format'
import { createTrpcClient } from '../../lib/trpc'
import { colors, radius } from '../../lib/theme'

type DocTarget = 'instructions' | 'workflow'

function formatLastRun(iso: string | null): string {
  if (!iso) return 'עדיין לא רץ'
  try {
    return new Date(iso).toLocaleString('he-IL', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

export default function AgentConfigScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { token } = useAuth()

  const [config, setConfig] = useState<AgentConfigFull | null>(null)
  const [allAgents, setAllAgents] = useState<AgentConfigFull[]>([])
  const [events, setEvents] = useState<MobileRoutableEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)

  const [enabled, setEnabled] = useState(false)
  const [times, setTimes] = useState<string[]>([])
  const [subscribedEvents, setSubscribedEvents] = useState<string[]>([])
  const [triggerMessage, setTriggerMessage] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [savedDisplayName, setSavedDisplayName] = useState('')
  const [newTime, setNewTime] = useState('')
  // Calendar optimizer only: per-time "today / tomorrow" (web AgentConfigPanel `scheduleDayOffsets`).
  const [dayOffsets, setDayOffsets] = useState<Record<string, 0 | 1>>({})
  const [newTimeOffset, setNewTimeOffset] = useState<0 | 1>(0)

  // Agent card + workflow markdown (REST /api/agents/{id}); loaded when the section is opened.
  const [docsOpen, setDocsOpen] = useState(false)
  const [docs, setDocs] = useState<AgentDocs | null>(null)
  const [docsError, setDocsError] = useState<string | null>(null)
  const [editingDoc, setEditingDoc] = useState<DocTarget | null>(null)
  const [docDraft, setDocDraft] = useState('')
  const [docSaving, setDocSaving] = useState(false)
  const [docStatus, setDocStatus] = useState<string | null>(null)

  const isCalendarOptimizer = id === CALENDAR_OPTIMIZER_AGENT_ID

  const load = useCallback(async () => {
    if (!token || !id) return
    setLoading(true)
    setError(null)
    try {
      const [res, namesRes] = await Promise.all([
        fetchAgentConfigs(token),
        createTrpcClient(token).settings.agentDisplayNames.get.query() as Promise<{
          rawNames?: Record<string, string>
        }>,
      ])
      const agents = res.agents as AgentConfigFull[]
      const cfg = agents.find((a) => a.agentId === id) ?? null
      setConfig(cfg)
      setAllAgents(agents)
      setEvents(res.events)
      if (cfg) {
        setEnabled(cfg.enabled)
        setTimes(sortTimes(cfg.scheduleTimes))
        setDayOffsets(offsetsForTimes(cfg.scheduleTimes, cfg.scheduleDayOffsets ?? {}))
        setSubscribedEvents([...cfg.subscribedEvents])
        setTriggerMessage(cfg.triggerMessage ?? '')
      }
      const custom = namesRes.rawNames?.[id] ?? ''
      setDisplayName(custom)
      setSavedDisplayName(custom)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'טעינה נכשלה')
    } finally {
      setLoading(false)
    }
  }, [token, id])

  useEffect(() => {
    void load()
  }, [load])

  const agentNameById = useMemo(
    () => new Map(allAgents.map((a) => [a.agentId, a.name])),
    [allAgents],
  )

  const dirty = useMemo(() => {
    if (!config) return false
    const savedTimes = sortTimes(config.scheduleTimes)
    const savedEvents = [...config.subscribedEvents].sort()
    return (
      enabled !== config.enabled ||
      times.join(',') !== savedTimes.join(',') ||
      subscribedEvents.join(',') !== savedEvents.join(',') ||
      triggerMessage.trim() !== (config.triggerMessage ?? '').trim() ||
      displayName.trim() !== savedDisplayName.trim() ||
      (isCalendarOptimizer && !sameOffsets(times, dayOffsets, config.scheduleDayOffsets ?? {}))
    )
  }, [config, enabled, times, subscribedEvents, triggerMessage, displayName, savedDisplayName, isCalendarOptimizer, dayOffsets])

  const addTime = (raw: string) => {
    const value = normalizeTime(raw)
    if (!value) {
      setError('פורמט שעה: HH:MM (למשל 07:00)')
      return
    }
    setNewTime('')
    setError(null)
    if (isCalendarOptimizer) setDayOffsets((prev) => ({ ...prev, [value]: times.includes(value) ? (prev[value] ?? 0) : newTimeOffset }))
    if (times.includes(value)) return
    setTimes(sortTimes([...times, value]))
  }

  const removeTime = (value: string) => {
    const next = times.filter((t) => t !== value)
    setTimes(next)
    if (next.length === 0 && !config?.continuous) setEnabled(false)
    setDayOffsets((prev) => {
      const copy = { ...prev }
      delete copy[value]
      return copy
    })
  }

  const openDocs = async () => {
    const next = !docsOpen
    setDocsOpen(next)
    if (!next || docs || !token || !id) return
    setDocsError(null)
    try {
      setDocs(await fetchAgentDocs(token, id))
    } catch (err) {
      setDocsError(err instanceof Error ? err.message : 'טעינת כרטיס הסוכן נכשלה')
    }
  }

  const startEditDoc = (target: DocTarget) => {
    if (!docs) return
    setDocStatus(null)
    setDocsError(null)
    setDocDraft(target === 'workflow' ? (docs.workflowContent ?? '') : docs.content)
    setEditingDoc(target)
  }

  const saveDoc = async () => {
    if (!token || !id || !docs || !editingDoc || docSaving) return
    if (!docDraft.trim()) {
      setDocsError('התוכן לא יכול להיות ריק')
      return
    }
    setDocSaving(true)
    setDocsError(null)
    try {
      await saveAgentDoc(token, id, editingDoc, docDraft)
      setDocs(editingDoc === 'workflow' ? { ...docs, workflowContent: docDraft } : { ...docs, content: docDraft })
      setEditingDoc(null)
      setDocStatus('נשמר ✓')
    } catch (err) {
      setDocsError(err instanceof Error ? err.message : 'השמירה נכשלה')
    } finally {
      setDocSaving(false)
    }
  }

  const onSave = async () => {
    if (!token || !id || !config || !dirty) return
    setSaving(true)
    setError(null)
    setStatus(null)
    try {
      await saveAgentSchedule(token, {
        agentId: id,
        // A polling agent is enabled by the switch alone; a clock agent needs at least one time.
        enabled: config.continuous || times.length > 0 ? enabled : false,
        scheduleTimes: times,
        ...(isCalendarOptimizer ? { scheduleDayOffsets: offsetsForTimes(times, dayOffsets) } : {}),
        triggerMessage: triggerMessage.trim() || null,
      })

      const savedEvents = [...config.subscribedEvents]
      for (const ev of events) {
        const before = savedEvents.includes(ev.typeId)
        const after = subscribedEvents.includes(ev.typeId)
        if (before !== after) {
          await setAgentEventSubscription(token, {
            agentId: id,
            typeId: ev.typeId,
            subscribed: after,
          })
        }
      }

      if (displayName.trim() !== savedDisplayName.trim()) {
        await setAgentDisplayName(token, id, displayName.trim() || null)
        setSavedDisplayName(displayName.trim())
      }

      await load()
      setStatus('ההגדרות נשמרו ✓')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שמירה נכשלה')
    } finally {
      setSaving(false)
    }
  }

  const onRunNow = async () => {
    if (!token || !id) return
    setRunning(true)
    setStatus(null)
    setError(null)
    try {
      const res = await runAgent(token, id)
      if (res.ok) {
        setStatus('הסוכן סיים — התוצאה נשלחה להתראות')
        await load()
      } else {
        setError(res.error ?? 'ההרצה נכשלה')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ההרצה נכשלה')
    } finally {
      setRunning(false)
    }
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    )
  }

  if (!config) {
    return (
      <View style={styles.center}>
        <Text style={styles.muted}>לא נמצאו הגדרות לסוכן</Text>
      </View>
    )
  }

  const continuous = config.continuous === true
  const canEnable = continuous || times.length > 0
  const suggestedChips = config.suggestedScheduleTimes
    .filter((t) => !times.includes(t))
    .map((t) => ({ key: t, label: `+ ${t}` }))

  return (
    <FormSheetScaffold
      title={config.name}
      onSave={() => void onSave()}
      saving={saving}
      saveDisabled={!dirty}
    >
      {config.role ? <Text style={styles.role}>{config.role}</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {status ? <Text style={styles.ok}>{status}</Text> : null}

      <Text style={styles.sectionTitle}>שם תצוגה</Text>
      <TextInput
        style={styles.input}
        value={displayName}
        onChangeText={setDisplayName}
        placeholder={config.name}
        placeholderTextColor={colors.textMuted}
        textAlign="right"
      />

      <ToggleRow
        label={continuous ? 'האזנה אוטומטית' : 'הרצה לפי שעה'}
        description={
          continuous
            ? 'הסוכן בודק באופן רציף (כל כמה דקות) אם יש רשומה חדשה ופועל מיד — ללא שעה קבועה.'
            : 'הסוכן ירוץ אוטומטית בשעות שתגדיר, כל יום.'
        }
        value={enabled}
        // Turning off must always be possible; turning on needs a time (unless it polls).
        disabled={saving || (!enabled && !canEnable)}
        onValueChange={setEnabled}
      />

      {!continuous ? (
        <>
          <Text style={styles.sectionTitle}>שעות הרצה</Text>
          {isCalendarOptimizer ? (
            <>
              <Text style={styles.hint}>בחר ״מחר״ כדי לקבל בערב את התוכנית ליום שאחרי ולהספיק לשנות.</Text>
              {times.map((t) => {
                const offset = dayOffsets[t] === 1 ? 1 : 0
                return (
                  <View key={t} style={styles.timeItem}>
                    <Text style={styles.timeValue}>{t}</Text>
                    <View style={styles.offsetGroup} accessibilityRole="radiogroup" accessibilityLabel={`יום הרצה עבור ${t}`}>
                      {([0, 1] as const).map((v) => (
                        <Pressable
                          key={v}
                          style={[styles.offsetBtn, offset === v && styles.offsetBtnOn]}
                          disabled={saving}
                          onPress={() => setDayOffsets((prev) => ({ ...prev, [t]: v }))}
                          accessibilityRole="radio"
                          accessibilityState={{ checked: offset === v }}
                        >
                          <Text style={[styles.offsetText, offset === v && styles.offsetTextOn]}>{v === 0 ? 'היום' : 'מחר'}</Text>
                        </Pressable>
                      ))}
                    </View>
                    <Pressable
                      style={styles.removeBtn}
                      disabled={saving}
                      onPress={() => removeTime(t)}
                      accessibilityRole="button"
                      accessibilityLabel={`הסר את השעה ${t}`}
                    >
                      <Text style={styles.removeText}>×</Text>
                    </Pressable>
                  </View>
                )
              })}
            </>
          ) : (
            <FilterChips
              items={times.map((t) => ({ key: t, label: `${t} ×` }))}
              selectedKeys={times.map((t) => t)}
              onSelect={(key) => removeTime(key)}
            />
          )}

          {suggestedChips.length > 0 ? (
            <FilterChips items={suggestedChips} selectedKeys={[]} onSelect={(key) => addTime(key)} />
          ) : null}

          <View style={styles.timeRow}>
            <TextInput
              style={[styles.input, styles.timeInput]}
              value={newTime}
              onChangeText={setNewTime}
              placeholder="07:00"
              placeholderTextColor={colors.textMuted}
              keyboardType="numbers-and-punctuation"
              textAlign="center"
              accessibilityLabel="שעה להוספה"
              onSubmitEditing={() => addTime(newTime)}
            />
            {isCalendarOptimizer ? (
              <View style={styles.offsetGroup} accessibilityRole="radiogroup" accessibilityLabel="יום הרצה">
                {([0, 1] as const).map((v) => (
                  <Pressable
                    key={v}
                    style={[styles.offsetBtn, newTimeOffset === v && styles.offsetBtnOn]}
                    disabled={saving}
                    onPress={() => setNewTimeOffset(v)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: newTimeOffset === v }}
                  >
                    <Text style={[styles.offsetText, newTimeOffset === v && styles.offsetTextOn]}>{v === 0 ? 'היום' : 'מחר'}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <Pressable
              style={[styles.runBtn, !newTime.trim() && styles.runBtnDisabled]}
              onPress={() => addTime(newTime)}
              disabled={!newTime.trim()}
            >
              <Text style={styles.runBtnText}>הוסף שעה</Text>
            </Pressable>
          </View>
        </>
      ) : null}

      <Text style={styles.sectionTitle}>הרצה לפי אירוע</Text>
      <View style={styles.group}>
        {events.map((ev) => {
          const checked = subscribedEvents.includes(ev.typeId)
          const owner = ev.routedAgentId
          const takenByOther = !!owner && owner !== id
          return (
            <Pressable
              key={ev.typeId}
              style={styles.eventRow}
              onPress={() =>
                setSubscribedEvents((prev) =>
                  checked ? prev.filter((x) => x !== ev.typeId) : [...prev, ev.typeId].sort(),
                )
              }
              accessibilityRole="checkbox"
              accessibilityState={{ checked }}
            >
              <Text style={styles.check}>{checked ? '☑' : '☐'}</Text>
              <View style={styles.eventText}>
                <Text style={styles.eventLabel}>{ev.label}</Text>
                <Text style={styles.eventDesc}>{ev.description}</Text>
                {takenByOther && !checked ? (
                  <Text style={styles.eventWarn}>
                    מטופל על ידי {agentNameById.get(owner!) ?? owner}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          )
        })}
      </View>

      <Text style={styles.sectionTitle}>הוראות להרצה</Text>
      <TextInput
        style={[styles.input, styles.textarea]}
        value={triggerMessage}
        onChangeText={setTriggerMessage}
        placeholder={config.defaultTriggerMessage}
        placeholderTextColor={colors.textMuted}
        multiline
        textAlign="right"
        textAlignVertical="top"
      />

      <View style={styles.actions}>
        <Pressable
          style={[styles.runBtn, running && styles.runBtnDisabled]}
          onPress={() => void onRunNow()}
          disabled={running || saving}
        >
          <Text style={styles.runBtnText}>{running ? 'מריץ…' : 'הרץ עכשיו'}</Text>
        </Pressable>
      </View>

      <Text style={styles.lastRun}>
        ריצה אחרונה: {formatLastRun(config.lastRunAt)}
        {config.lastRunStatus === 'ok' ? ' · הצליחה' : ''}
        {config.lastRunStatus === 'error' && config.lastRunError
          ? ` · נכשלה: ${config.lastRunError}`
          : ''}
      </Text>

      <Pressable
        style={styles.docsToggle}
        onPress={() => void openDocs()}
        accessibilityRole="button"
        accessibilityState={{ expanded: docsOpen }}
      >
        <Text style={styles.sectionTitleInline}>{docsOpen ? '▼' : '◀'} כרטיס הסוכן ו-Workflow</Text>
      </Pressable>
      {docsOpen ? (
        <View style={styles.docs}>
          {docsError ? <Text style={styles.error}>{docsError}</Text> : null}
          {docStatus ? <Text style={styles.ok}>{docStatus}</Text> : null}
          {!docs ? (
            docsError ? (
              <Pressable
                style={styles.runBtn}
                onPress={() => {
                  setDocsOpen(false)
                  setDocsError(null)
                }}
              >
                <Text style={styles.runBtnText}>סגור</Text>
              </Pressable>
            ) : (
              <ActivityIndicator color={colors.accent} />
            )
          ) : (
            (['instructions', 'workflow'] as const).map((target) => {
              const content = target === 'workflow' ? docs.workflowContent : docs.content
              const title = target === 'workflow' ? `Workflow${docs.workflowFile ? ` · ${docs.workflowFile}` : ''}` : 'כרטיס הסוכן'
              if (target === 'workflow' && !docs.workflowFile) {
                return (
                  <Text key={target} style={styles.hint}>
                    לסוכן הזה אין קובץ Workflow.
                  </Text>
                )
              }
              const editing = editingDoc === target
              return (
                <View key={target} style={styles.docBlock}>
                  <View style={styles.docHeader}>
                    <Text style={styles.docTitle} numberOfLines={1}>
                      {title}
                    </Text>
                    {editing ? null : (
                      <Pressable
                        style={styles.runBtn}
                        disabled={editingDoc !== null}
                        onPress={() => startEditDoc(target)}
                        accessibilityRole="button"
                        accessibilityLabel={`ערוך ${title}`}
                      >
                        <Text style={styles.runBtnText}>ערוך</Text>
                      </Pressable>
                    )}
                  </View>
                  {editing ? (
                    <>
                      <TextInput
                        style={[styles.input, styles.docInput]}
                        value={docDraft}
                        onChangeText={setDocDraft}
                        multiline
                        scrollEnabled
                        autoCapitalize="none"
                        autoCorrect={false}
                        textAlignVertical="top"
                        editable={!docSaving}
                        accessibilityLabel={title}
                      />
                      <View style={styles.docActions}>
                        <Pressable
                          style={[styles.saveDocBtn, docSaving && styles.runBtnDisabled]}
                          disabled={docSaving}
                          onPress={() => void saveDoc()}
                          accessibilityRole="button"
                        >
                          <Text style={styles.saveDocText}>{docSaving ? 'שומר…' : 'שמור'}</Text>
                        </Pressable>
                        <Pressable
                          style={styles.runBtn}
                          disabled={docSaving}
                          onPress={() => {
                            setEditingDoc(null)
                            setDocsError(null)
                          }}
                          accessibilityRole="button"
                        >
                          <Text style={styles.runBtnText}>ביטול</Text>
                        </Pressable>
                      </View>
                    </>
                  ) : (
                    <Text style={styles.docText} selectable>
                      {content?.trim() ? content : '—'}
                    </Text>
                  )}
                </View>
              )
            })
          )}
        </View>
      ) : null}
    </FormSheetScaffold>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  muted: { color: colors.textMuted, writingDirection: 'rtl' },
  sectionTitle: {
    color: colors.gold,
    fontSize: 14,
    fontWeight: '600',
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 12,
    marginBottom: 8,
  },
  input: {
    backgroundColor: colors.surface,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: colors.text,
    fontSize: 16,
    minHeight: 48,
  },
  textarea: { minHeight: 96 },
  timeRow: { flexDirection: 'row-reverse', gap: 8, alignItems: 'center', marginTop: 8 },
  timeInput: { flex: 1, maxWidth: 120 },
  group: {
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
  },
  eventRow: {
    flexDirection: 'row-reverse',
    alignItems: 'flex-start',
    gap: 10,
    padding: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.surfaceCard,
  },
  check: { color: colors.accent, fontSize: 18, width: 24 },
  eventText: { flex: 1, gap: 4 },
  eventLabel: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '500',
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  eventDesc: {
    color: colors.textMuted,
    fontSize: 12,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  eventWarn: {
    color: colors.coral,
    fontSize: 12,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  actions: { flexDirection: 'row-reverse', marginTop: 16 },
  runBtn: {
    backgroundColor: colors.surface,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: 44,
    justifyContent: 'center',
  },
  runBtnDisabled: { opacity: 0.4 },
  runBtnText: { color: colors.text, fontWeight: '600', writingDirection: 'rtl' },
  lastRun: {
    color: colors.textMuted,
    fontSize: 12,
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 12,
  },
  error: { color: colors.error, textAlign: 'right', writingDirection: 'rtl' },
  ok: { color: colors.success, textAlign: 'right', writingDirection: 'rtl' },
  role: { color: colors.textMuted, fontSize: 13, lineHeight: 19, textAlign: 'right', writingDirection: 'rtl' },
  hint: { color: colors.textMuted, fontSize: 12, lineHeight: 18, textAlign: 'right', writingDirection: 'rtl' },
  timeItem: { flexDirection: 'row-reverse', alignItems: 'center', gap: 10, minHeight: 48 },
  timeValue: { color: colors.text, fontSize: 16, fontWeight: '600', minWidth: 56, textAlign: 'center', fontVariant: ['tabular-nums'] },
  offsetGroup: {
    flexDirection: 'row-reverse',
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    overflow: 'hidden',
  },
  offsetBtn: { minHeight: 44, minWidth: 56, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
  offsetBtnOn: { backgroundColor: colors.accent + '22' },
  offsetText: { color: colors.textMuted, fontSize: 13, writingDirection: 'rtl' },
  offsetTextOn: { color: colors.accent, fontWeight: '600' },
  removeBtn: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  removeText: { color: colors.textMuted, fontSize: 24, lineHeight: 28 },
  docsToggle: { minHeight: 44, justifyContent: 'center', marginTop: 12 },
  sectionTitleInline: { color: colors.gold, fontSize: 14, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl' },
  docs: { gap: 12 },
  docBlock: {
    gap: 8,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceCard,
    padding: 12,
  },
  docHeader: { flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  docTitle: { flex: 1, color: colors.text, fontSize: 14, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl' },
  // Agent cards mix Hebrew and English markdown; left-aligned monospace-ish reads best for both.
  docText: { color: colors.textMuted, fontSize: 12, lineHeight: 18 },
  docInput: { minHeight: 220, maxHeight: 360, fontSize: 13, backgroundColor: colors.surfaceHover },
  docActions: { flexDirection: 'row-reverse', gap: 8 },
  saveDocBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.button,
    paddingHorizontal: 18,
    minHeight: 44,
    justifyContent: 'center',
  },
  saveDocText: { color: colors.bg, fontWeight: '700', writingDirection: 'rtl' },
})
