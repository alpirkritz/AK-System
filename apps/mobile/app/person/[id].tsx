import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  StyleSheet,
  Switch,
  View,
} from 'react-native'
import { Text } from '../../components/Text'
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router'
import { EntityPicker } from '../../components/EntityPicker'
import { FormSheetScaffold } from '../../components/FormSheetScaffold'
import { OptionPickerSheet } from '../../components/OptionPickerSheet'
import { PersonAliasesEditor } from '../../components/PersonAliasesEditor'
import { PersonFormFields } from '../../components/PersonFormFields'
import { PersonMergePanel } from '../../components/PersonMergePanel'
import { PersonQuickAdd } from '../../components/PersonQuickAdd'
import { PersonTopicsSection } from '../../components/MeetingTopicsSection'
import { MeetingNotesList, RelatedMeetingRows } from '../../components/RelatedLists'
import { WaitingListView, withoutItem } from '../../components/WaitingList'
import { useAuth } from '../../lib/auth'
import {
  deletePerson,
  dismissPersonTrait,
  fetchPersonContext,
  fetchPersonTraitDetail,
  fetchWaiting,
  restorePersonTrait,
  setCaptureWhatsapp,
  toggleTaskDone,
  updateTask,
  writePersonTraits,
  type MobilePersonContext,
  type MobileTask,
  type MobileTraitDetail,
  type MobileTraitSummary,
  type MobileWaitingBuckets,
  type MobileWarmthPoint,
} from '../../lib/data'
import {
  addProjectPerson,
  createPersonFull,
  fetchOwedByMe,
  fetchPeopleFilterOptions,
  fetchPersonFull,
  fetchPersonRelatedFull,
  fetchProjectsFull,
  removeProjectPerson,
  updatePersonFull,
  type MobilePeopleFilterOptions,
  type MobilePersonRelated,
  type MobileProjectFull,
} from '../../lib/data-people'
import {
  EMPTY_PERSON_FORM,
  buildPersonPayload,
  linkedinUrl,
  mailtoUrl,
  personToForm,
  shortDateLabel,
  telUrl,
  type PersonForm,
} from '../../lib/people-helpers'
import { todayKey } from '../../lib/task-due'
import { flattenWaiting } from '../../lib/waiting'
import { colors, radius } from '../../lib/theme'
import { formatSentiment, WARMTH_TREND_LABEL } from '../../lib/warmth-format'

function shortDate(iso: string): string {
  const d = new Date(iso)
  return `${d.getDate()}.${d.getMonth() + 1}`
}

const SOURCE_LABEL: Record<string, string> = { meeting_analysis: 'פגישה', whatsapp_dm_summary: 'וואטסאפ', email_thread: 'מייל' }

const STATUS_LABELS: Record<string, string> = {
  not_started: 'לא התחיל',
  pending: 'ממתין',
  in_progress: 'בתהליך',
  blocked: 'תקוע',
  done: 'הושלם',
  cancelled: 'בוטל',
}

const STATUS_COLORS: Record<string, string> = {
  not_started: '#94a3b8',
  pending: '#f59e0b',
  in_progress: '#3b82f6',
  blocked: '#ef4444',
  done: '#22c55e',
  cancelled: '#6b7280',
}

const STATUSES = ['not_started', 'pending', 'in_progress', 'blocked', 'done', 'cancelled'] as const

function sortPersonTasks(tasks: MobileTask[]): MobileTask[] {
  const today = new Date().toISOString().slice(0, 10)
  function duePriority(t: MobileTask): number {
    if (!t.dueDate) return 3
    if (t.dueDate < today) return 0
    if (t.dueDate === today) return 1
    return 2
  }
  return [...tasks].sort((a, b) => {
    const pa = duePriority(a), pb = duePriority(b)
    if (pa !== pb) return pa - pb
    if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate)
    return 0
  })
}

function traitClause(label: string, line: string): string {
  return line.startsWith(label) ? line.slice(label.length).trim() : line
}

function jerusalemDay(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric' }).formatToParts(new Date(iso))
  return `${Number(parts.find((p) => p.type === 'day')?.value)}.${Number(parts.find((p) => p.type === 'month')?.value)}`
}

function shortDay(isoDate: string): string {
  const [, m, d] = isoDate.slice(0, 10).split('-')
  return d && m ? `${Number(d)}.${Number(m)}` : isoDate
}

function TraitsBlock({
  token,
  personId,
  summary,
  onChange,
  onOpen,
}: {
  token: string
  personId: string
  summary: MobileTraitSummary
  onChange: (next: MobileTraitSummary) => void
  onOpen: (href: string) => void
}) {
  const [writing, setWriting] = useState(false)
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState<MobileTraitDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [undo, setUndo] = useState<string | null>(null)

  useEffect(() => {
    if (!undo) return
    const timer = setTimeout(() => setUndo(null), 5000)
    return () => clearTimeout(timer)
  }, [undo])

  const run = async () => {
    setWriting(true)
    setError(null)
    try {
      onChange(await writePersonTraits(token, personId))
      if (open) setDetail(await fetchPersonTraitDetail(token, personId))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'לא הצלחנו לנתח. התכונות הקודמות נשמרו. נסה שוב.')
    } finally {
      setWriting(false)
    }
  }

  const toggle = async () => {
    const next = !open
    setOpen(next)
    if (next && !detail) {
      try { setDetail(await fetchPersonTraitDetail(token, personId)) } catch { setError('לא הצלחנו לטעון את הפירוט.') }
    }
  }

  if (!summary.hasSources && summary.traits.length === 0) return <Text style={styles.contextMuted}>אין עדיין שיחות לנתח.</Text>

  return (
    <View style={styles.contextCard}>
      <Text style={styles.contextTitle}>אופי</Text>
      {summary.traits.length === 0 ? (
        <>
          <Text style={styles.contextLine}>{summary.traitsAt ? 'השיחות נקראו, ועדיין אין תכונה שחוזרת על עצמה.' : 'עוד אין תכונות.'}</Text>
          <Pressable onPress={() => void run()} disabled={writing} style={styles.traitButton} accessibilityRole="button">
            <Text style={styles.traitButtonText}>{writing ? 'מנתח…' : summary.traitsAt ? 'נתח שוב' : 'נתח אופי'}</Text>
          </Pressable>
        </>
      ) : (
        <>
          {summary.traits.map((trait) => (
            <Text key={trait.id} style={styles.traitLine}>
              <Text style={styles.traitLabel}>{trait.label}</Text>
              {traitClause(trait.label, trait.line) ? <Text style={styles.contextLine}> {traitClause(trait.label, trait.line)}</Text> : null}
            </Text>
          ))}
          {summary.traits.length < 3 ? <Text style={styles.contextMuted}>צריך עוד שיחות כדי לתאר אותו בביטחון.</Text> : null}
          {summary.traitsAt ? <Text style={styles.contextMuted}>לפי {summary.sourceCount} שיחות · {jerusalemDay(summary.traitsAt)}</Text> : null}
          {summary.stale ? (
            <Pressable onPress={() => void run()} disabled={writing} accessibilityRole="button">
              <Text style={styles.contextMuted}>{writing ? 'מנתח…' : 'יש שיחות חדשות · נתח שוב'}</Text>
            </Pressable>
          ) : null}
          <Pressable onPress={() => void toggle()} style={styles.detailRow} accessibilityRole="button" accessibilityState={{ expanded: open }}>
            <Text style={styles.contextLine}>פירוט תכונות</Text>
            <Text style={styles.countPill}>{summary.evidenceCount}</Text>
            <Text style={styles.contextMuted}>{open ? '▴' : '▾'}</Text>
          </Pressable>
          {open && detail ? detail.shown.map((trait) => (
            <View key={trait.id} style={styles.traitGroup}>
              <Text style={styles.traitLabel}>{trait.label}</Text>
              <Text style={styles.contextLine}>{trait.reasoning}</Text>
              <Text style={styles.contextMuted}>{trait.supportCount} שיחות</Text>
              {trait.evidence.map((ev) => (
                <Pressable key={ev.observationId} disabled={!ev.href} onPress={() => ev.href && onOpen(ev.href)} accessibilityRole="link">
                  <Text style={styles.contextMuted}>
                    {SOURCE_LABEL[ev.sourceKind] ?? ev.sourceKind} · {shortDay(ev.sourceDate)}{ev.quote ? ` · "${ev.quote}"` : ''}
                  </Text>
                </Pressable>
              ))}
              <Pressable onPress={() => {
                void dismissPersonTrait(token, trait.id).then(() => {
                  setUndo(trait.id)
                  onChange({ ...summary, traits: summary.traits.filter((t) => t.id !== trait.id), evidenceCount: Math.max(0, summary.evidenceCount - trait.evidence.length) })
                  setDetail({ ...detail, shown: detail.shown.filter((t) => t.id !== trait.id) })
                }).catch(() => setError('לא הצלחנו להסתיר.'))
              }} accessibilityRole="button">
                <Text style={styles.contextMuted}>הסתר תכונה</Text>
              </Pressable>
            </View>
          )) : null}
          {open && detail && detail.once.length > 0 ? (
            <View>
              <Text style={styles.contextMuted}>נראה פעם אחת ({detail.once.length})</Text>
              {detail.once.map((trait) => (
                <Text key={trait.id} style={styles.contextMuted}>
                  {trait.label}{trait.evidence[0] ? ` · ${SOURCE_LABEL[trait.evidence[0].sourceKind] ?? ''} · ${shortDay(trait.evidence[0].sourceDate)}` : ''}
                </Text>
              ))}
            </View>
          ) : null}
          {open && summary.hasSources ? (
            <Pressable onPress={() => void run()} disabled={writing} accessibilityRole="button">
              <Text style={styles.contextMuted}>{writing ? 'מנתח…' : 'נתח שוב'}</Text>
            </Pressable>
          ) : null}
        </>
      )}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {undo ? (
        <Pressable onPress={() => {
          void restorePersonTrait(token, undo).then(async () => {
            setUndo(null)
            const ctx = await fetchPersonContext(token, personId)
            if (ctx) onChange(ctx.traits)
            setDetail(await fetchPersonTraitDetail(token, personId))
          }).catch(() => setError('לא הצלחנו לבטל.'))
        }} accessibilityRole="button">
          <Text style={styles.contextLine}>התכונה הוסתרה · בטל</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

function WarmthCard({
  warmth,
  onOpen,
}: {
  warmth: MobilePersonContext['warmth']
  onOpen: (meetingId: string) => void
}) {
  const ordered = [...warmth.timeline].reverse()
  const trend = warmth.trend
  return (
    <View style={styles.contextCard}>
      <View style={styles.contextHeader}>
        <Text style={styles.contextTitle}>קשר</Text>
        {trend ? (
          <Text style={[styles.warmth, trend === 'cooling' ? styles.cooling : trend === 'warming' ? styles.warming : styles.contextMuted]}>
            {trend === 'cooling' ? '↓' : trend === 'warming' ? '↑' : '·'} {WARMTH_TREND_LABEL[trend]}
          </Text>
        ) : (
          <Text style={styles.contextMuted}>אין עדיין מספיק שיחות למגמה</Text>
        )}
      </View>
      <SentimentChart points={ordered} />
      <Text style={styles.contextMuted}>
        ממוצע אחרון {formatSentiment(warmth.recentAvg)} · ממוצע קודם {formatSentiment(warmth.olderAvg)}
      </Text>
      {warmth.timeline.map((p) => (
        <Pressable key={p.meetingId} onPress={() => onOpen(p.meetingId)} accessibilityRole="link" style={styles.pointRow}>
          <Text style={styles.pointDate}>{shortDate(p.date)}</Text>
          <Text style={styles.pointTitle} numberOfLines={1}>{p.title}</Text>
          {p.score != null ? <Text style={styles.pointScore}>{p.score}/10</Text> : null}
          <Text style={[styles.pointSentiment, p.sentiment < 0 ? styles.cooling : styles.warming]}>{formatSentiment(p.sentiment)}</Text>
        </Pressable>
      ))}
    </View>
  )
}

function SentimentChart({ points }: { points: MobileWarmthPoint[] }) {
  return (
    <View style={styles.chart}>
      <View style={styles.zeroLine} />
      {points.map((p) => {
        const mag = Math.min(1, Math.abs(p.sentiment))
        const height = Math.max(3, mag * 28)
        const up = p.sentiment >= 0
        return (
          <View key={p.meetingId} style={styles.barSlot}>
            <View
              style={[
                styles.bar,
                { height, backgroundColor: up ? colors.success : '#facc15' },
                up ? { bottom: 32 } : { top: 32 },
              ]}
            />
          </View>
        )
      })}
    </View>
  )
}

function durationLabel(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

type PersonTab = 'meeting' | 'details' | 'history'

const TABS: { key: PersonTab; label: string }[] = [
  { key: 'meeting', label: 'במפגש' },
  { key: 'details', label: 'פרטים' },
  { key: 'history', label: 'היסטוריה' },
]

const EMPTY_OPTIONS: MobilePeopleFilterOptions = { tags: [], companies: [], goals: [], roles: [], expertIn: [] }

function openExternal(url: string | null) {
  if (!url) return
  void Linking.openURL(url).catch(() => Alert.alert('שגיאה', 'לא ניתן לפתוח'))
}

export default function PersonDetailScreen() {
  const { id, merge: mergeParam } = useLocalSearchParams<{ id: string; merge?: string }>()
  const isNew = !id || id === 'new'
  const { token } = useAuth()
  const router = useRouter()

  const [loading, setLoading] = useState(!isNew)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [formLoaded, setFormLoaded] = useState(false)
  const [statusTask, setStatusTask] = useState<MobileTask | null>(null)

  const [tab, setTab] = useState<PersonTab>(isNew || mergeParam ? 'details' : 'meeting')
  const [form, setForm] = useState<PersonForm>(EMPTY_PERSON_FORM)
  const [options, setOptions] = useState<MobilePeopleFilterOptions>(EMPTY_OPTIONS)
  const [related, setRelated] = useState<MobilePersonRelated | null>(null)
  const [togglingTaskId, setTogglingTaskId] = useState<string | null>(null)
  const [context, setContext] = useState<MobilePersonContext | null>(null)
  const [waiting, setWaiting] = useState<MobileWaitingBuckets | null>(null)
  const [owed, setOwed] = useState<MobileWaitingBuckets | null>(null)
  const [captureSaving, setCaptureSaving] = useState(false)
  const [projectPickerOpen, setProjectPickerOpen] = useState(false)
  const [allProjects, setAllProjects] = useState<MobileProjectFull[] | null>(null)
  const [projectBusy, setProjectBusy] = useState(false)
  const [mergeOpen, setMergeOpen] = useState(!!mergeParam)
  const hasLoadedOnce = useRef(false)

  const patchForm = useCallback((patch: Partial<PersonForm>) => setForm((f) => ({ ...f, ...patch })), [])

  const toggleCapture = async (enabled: boolean) => {
    if (!token || isNew || !context) return
    setCaptureSaving(true)
    try {
      const on = await setCaptureWhatsapp(token, id, enabled)
      setContext({ ...context, captureWhatsapp: on })
    } catch (err) {
      Alert.alert('שגיאה', err instanceof Error ? err.message : 'השמירה נכשלה')
    } finally {
      setCaptureSaving(false)
    }
  }

  /** Everything around the form: lists, context, counts. Safe to re-run; never touches the form. */
  const loadRelated = useCallback(async () => {
    if (!token || isNew) return
    const [rel, ctx, theyOwe, iOwe] = await Promise.all([
      fetchPersonRelatedFull(token, id).catch(() => null),
      fetchPersonContext(token, id).catch(() => null),
      fetchWaiting(token, id).catch(() => null),
      fetchOwedByMe(token, id).catch(() => null),
    ])
    if (rel) setRelated(rel)
    if (ctx) setContext(ctx)
    if (theyOwe) setWaiting(theyOwe)
    if (iOwe) setOwed(iOwe)
  }, [token, id, isNew])

  useEffect(() => {
    if (!token) return
    let cancelled = false
    void (async () => {
      setLoading(!isNew)
      setError(null)
      try {
        const [person, filterOptions] = await Promise.all([
          isNew ? Promise.resolve(null) : fetchPersonFull(token, id),
          fetchPeopleFilterOptions(token).catch(() => null),
        ])
        if (cancelled) return
        if (filterOptions) setOptions(filterOptions)
        if (isNew) return
        if (!person) {
          setNotFound(true)
          setError('איש הקשר לא נמצא')
          return
        }
        setForm(personToForm(person))
        setFormLoaded(true)
        await loadRelated()
        hasLoadedOnce.current = true
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'טעינה נכשלה')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [token, id, isNew, loadRelated])

  // Coming back from a task, a meeting or a project opened from here: refresh the lists, keep the form.
  useFocusEffect(
    useCallback(() => {
      if (!hasLoadedOnce.current) return
      void loadRelated()
    }, [loadRelated]),
  )

  const onSave = async () => {
    // The server writes every column on update: never save a form the load did not fill.
    if (!token || saving || notFound || (!isNew && !formLoaded)) return
    const payload = buildPersonPayload(form)
    if (!payload.name) {
      setError('צריך שם')
      return
    }
    if (form.contactFrequencyDays.trim() && payload.contactFrequencyDays === undefined) {
      setError('תדירות (ימים) צריכה להיות מספר חיובי')
      setTab('details')
      return
    }
    setSaving(true)
    setError(null)
    try {
      if (isNew) await createPersonFull(token, payload)
      else await updatePersonFull(token, id, payload)
      router.back()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שמירה נכשלה')
    } finally {
      setSaving(false)
    }
  }

  const setPersonTasks = (update: (tasks: MobileTask[]) => MobileTask[]) =>
    setRelated((r) => (r ? { ...r, tasks: update(r.tasks) } : r))

  const onTogglePersonTask = async (task: MobileTask) => {
    if (!token || togglingTaskId) return
    setTogglingTaskId(task.id)
    try {
      const updated = await toggleTaskDone(token, task.id)
      setPersonTasks((prev) =>
        prev.map((t) => (t.id === task.id ? { ...t, done: updated.done, status: updated.status } : t)),
      )
    } catch {
      Alert.alert('שגיאה', 'עדכון נכשל')
    } finally {
      setTogglingTaskId(null)
    }
  }

  // Android's Alert shows at most three buttons, so the six statuses need a sheet.
  const onUpdateTaskStatus = (task: MobileTask) => setStatusTask(task)

  const applyTaskStatus = (task: MobileTask, status: string) => {
    if (!token) return
    void updateTask(token, task.id, { status })
      .then((updated) => {
        setPersonTasks((prev) =>
          prev.map((t) =>
            t.id === task.id ? { ...t, status: updated.status, done: updated.done } : t,
          ),
        )
      })
      .catch(() => Alert.alert('שגיאה', 'עדכון נכשל'))
  }

  const openProjectPicker = () => {
    const next = !projectPickerOpen
    setProjectPickerOpen(next)
    if (next && !allProjects && token) {
      void fetchProjectsFull(token)
        .then(setAllProjects)
        .catch(() => setAllProjects([]))
    }
  }

  const onAddToProject = async (projectId: string) => {
    if (!token || isNew || projectBusy) return
    setProjectBusy(true)
    try {
      await addProjectPerson(token, projectId, id)
      setProjectPickerOpen(false)
      await loadRelated()
    } catch {
      Alert.alert('שגיאה', 'השיוך לפרויקט נכשל')
    } finally {
      setProjectBusy(false)
    }
  }

  const onRemoveFromProject = async (projectId: string) => {
    if (!token || isNew || projectBusy) return
    setProjectBusy(true)
    try {
      await removeProjectPerson(token, projectId, id)
      await loadRelated()
    } catch {
      Alert.alert('שגיאה', 'הסרת השיוך נכשלה')
    } finally {
      setProjectBusy(false)
    }
  }

  const onDelete = () => {
    Alert.alert('מחיקת איש קשר', 'למחוק את איש הקשר?', [
      { text: 'ביטול', style: 'cancel' },
      {
        text: 'מחק',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            if (!token || isNew) return
            try {
              await deletePerson(token, id)
              router.back()
            } catch {
              setError('מחיקה נכשלה')
            }
          })()
        },
      },
    ])
  }

  const name = form.name
  const personTasks = related?.tasks ?? []
  const meetings = related?.meetings ?? []
  const meetingNotes = related?.meetingNotes ?? []
  const linkedProjects = related?.projects ?? []
  const meetingCount = meetings.length
  const taskCount = personTasks.length

  const theyOweItems = waiting ? flattenWaiting(waiting) : []
  const iOweItems = owed ? flattenWaiting(owed) : []
  // Tasks already shown under "אני חייב/ת" or "חייב/ת לי" are not repeated as shared.
  const shownAsOwed = new Set([...theyOweItems, ...iOweItems].filter((i) => i.kind === 'task').map((i) => i.id))
  const openPersonTasks = sortPersonTasks(personTasks.filter((t) => !t.done && !shownAsOwed.has(t.id)))
  const displayPersonTasks = openPersonTasks.slice(0, 10)
  const morePersonTasks = openPersonTasks.length - displayPersonTasks.length
  const nothingOpen = theyOweItems.length === 0 && iOweItems.length === 0 && openPersonTasks.length === 0

  const today = todayKey()
  const lastMeeting = meetings.find((m) => m.date <= today) ?? null

  const tel = telUrl(form.phone)
  const mail = mailtoUrl(form.email)
  const linkedin = linkedinUrl(form.linkedin)

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    )
  }

  if (isNew) {
    return (
      <FormSheetScaffold
        title="איש קשר חדש"
        onSave={() => void onSave()}
        saving={saving}
        saveDisabled={!form.name.trim()}
      >
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <PersonFormFields form={form} onChange={patchForm} options={options} />
      </FormSheetScaffold>
    )
  }

  if (notFound || (!isNew && !formLoaded && !loading)) {
    return (
      <FormSheetScaffold title="פרטי איש קשר">
        <Text style={styles.error}>{error ?? 'איש הקשר לא נמצא'}</Text>
      </FormSheetScaffold>
    )
  }

  const meetingTab = (
    <>
      <View style={styles.summaryRow}>
        <View style={[styles.summaryCard, (owed?.overdue.length ?? 0) > 0 && styles.summaryCardLate]}>
          <Text style={styles.summaryLabel}>אני חייב/ת</Text>
          <Text style={[styles.summaryCount, { color: colors.warning }]}>{iOweItems.length}</Text>
          {(owed?.overdue.length ?? 0) > 0 ? <Text style={styles.summaryLate}>● באיחור</Text> : null}
        </View>
        <View style={[styles.summaryCard, (waiting?.overdue.length ?? 0) > 0 && styles.summaryCardLate]}>
          <Text style={styles.summaryLabel}>חייב/ת לי</Text>
          <Text style={[styles.summaryCount, { color: colors.accent }]}>{theyOweItems.length}</Text>
          {(waiting?.overdue.length ?? 0) > 0 ? <Text style={styles.summaryLate}>● באיחור</Text> : null}
        </View>
      </View>

      {nothingOpen ? (
        <Text style={styles.emptyNote}>אין מה לסגור איתו/ה כרגע. אפשר להוסיף משימה או התחייבות.</Text>
      ) : null}

      {owed && iOweItems.length > 0 ? (
        <View style={styles.contextCard}>
          <Text style={styles.contextTitle}>אני חייב/ת · {iOweItems.length}</Text>
          <WaitingListView
            buckets={owed}
            view="time"
            showPerson={false}
            onDone={(item) => setOwed((w) => (w ? withoutItem(w, item) : w))}
          />
        </View>
      ) : null}

      {waiting && theyOweItems.length > 0 ? (
        <View style={styles.contextCard}>
          <Text style={styles.contextTitle}>חייב/ת לי · {theyOweItems.length}</Text>
          <WaitingListView
            buckets={waiting}
            view="time"
            showPerson={false}
            onDone={(item) => setWaiting((w) => (w ? withoutItem(w, item) : w))}
          />
        </View>
      ) : null}

      {displayPersonTasks.length > 0 ? (
        <View style={styles.contextCard}>
          <Text style={styles.contextTitle}>משימות משותפות · {openPersonTasks.length}</Text>
          {displayPersonTasks.map((task) => (
            <View key={task.id} style={styles.personTaskRow}>
              <Pressable
                onPress={() => void onTogglePersonTask(task)}
                disabled={togglingTaskId === task.id}
                style={styles.personTaskCheck}
                accessibilityRole="button"
                accessibilityLabel="סמן כהושלם"
              >
                <Text style={styles.personCheckIcon}>
                  {togglingTaskId === task.id ? '…' : '○'}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => onUpdateTaskStatus(task)}
                style={[
                  styles.statusChip,
                  { backgroundColor: (STATUS_COLORS[task.status ?? 'not_started'] ?? '#94a3b8') + '33' },
                ]}
                accessibilityRole="button"
                accessibilityLabel={`סטטוס: ${STATUS_LABELS[task.status ?? 'not_started'] ?? ''}`}
              >
                <Text
                  style={[
                    styles.statusChipText,
                    { color: STATUS_COLORS[task.status ?? 'not_started'] ?? '#94a3b8' },
                  ]}
                >
                  {STATUS_LABELS[task.status ?? 'not_started'] ?? task.status}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => router.push(`/task/${task.id}` as Href)}
                style={styles.personTaskBody}
                accessibilityRole="button"
              >
                <Text style={styles.contextLine} numberOfLines={2}>{task.title}</Text>
                {task.dueDate ? (
                  <Text style={styles.contextMuted}>{shortDay(task.dueDate)}</Text>
                ) : null}
              </Pressable>
            </View>
          ))}
          {morePersonTasks > 0 ? (
            <Pressable onPress={() => router.push('/tasks' as Href)} accessibilityRole="link" style={styles.linkHit}>
              <Text style={styles.commitmentsLink}>הצג הכול ({openPersonTasks.length})</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {token ? <PersonQuickAdd token={token} personId={id} onAdded={() => void loadRelated()} /> : null}
      {id && name ? <PersonTopicsSection personId={id} personName={name} /> : null}

      {lastMeeting || form.notes.trim() ? (
        <View style={styles.contextCard}>
          <Text style={styles.contextTitle}>חשוב לדעת</Text>
          {lastMeeting ? (
            <Pressable
              onPress={() => router.push(`/meeting/${lastMeeting.id}` as Href)}
              accessibilityRole="link"
              style={styles.linkHit}
            >
              <Text style={styles.contextMuted}>
                פגישה אחרונה: {lastMeeting.title} · {shortDateLabel(lastMeeting.date)}
              </Text>
            </Pressable>
          ) : null}
          {form.notes.trim() ? <Text style={styles.contextLine}>{form.notes.trim()}</Text> : null}
        </View>
      ) : null}

      {context && token ? (
        <TraitsBlock
          token={token}
          personId={id}
          summary={context.traits}
          onChange={(traits) => setContext({ ...context, traits })}
          onOpen={(href) => {
            if (href.startsWith('http')) void Linking.openURL(href).catch(() => Alert.alert('שגיאה', 'לא ניתן לפתוח'))
            else if (href.startsWith('/meetings/')) router.push(`/meeting/${href.slice('/meetings/'.length)}` as Href)
          }}
        />
      ) : null}

      {context && context.warmth.timeline.length > 0 ? (
        <WarmthCard
          warmth={context.warmth}
          onOpen={(meetingId) => router.push(`/meeting/${meetingId}` as Href)}
        />
      ) : null}

      {context && (context.recommendation || context.openLoops.length > 0 || context.circles.length > 0) ? (
        <View style={styles.contextCard}>
          <View style={styles.contextHeader}>
            <Text style={styles.contextTitle}>הקשר</Text>
          </View>
          {context.recommendation ? <Text style={styles.recommendation}>{context.recommendation}</Text> : null}
          {context.openLoops.slice(0, 5).map((l, i) => (
            <Pressable key={`${l.meetingId}-${i}`} onPress={() => router.push(`/meeting/${l.meetingId}` as Href)} accessibilityRole="link">
              <Text style={styles.contextLine}>• {shortDate(l.meetingDate)} · {l.content}</Text>
            </Pressable>
          ))}
          {context.whatsappSinceCount > 0 ? (
            <Text style={styles.contextMuted}>{context.whatsappSinceCount} הודעות וואטסאפ מאז הפגישה האחרונה</Text>
          ) : null}
          {context.circles.length > 0 ? (
            <Text style={styles.contextMuted}>חוגים: {context.circles.map((c) => c.seriesTitle).join(', ')}</Text>
          ) : null}
        </View>
      ) : null}

      {context ? (
        <View style={styles.contextCard}>
          <View style={styles.captureRow}>
            <Text style={styles.contextTitle}>תיעוד וואטסאפ 1:1</Text>
            <Switch
              value={context.captureWhatsapp}
              onValueChange={toggleCapture}
              disabled={captureSaving || (!context.captureWhatsapp && !context.captureReachable)}
              trackColor={{ true: colors.accent, false: colors.border }}
              accessibilityLabel="תיעוד וואטסאפ 1:1"
            />
          </View>
          <Text style={styles.contextMuted}>
            {context.captureWhatsapp
              ? 'הודעות חדשות בצ׳אט הפרטי נשמרות בכרטיס'
              : context.captureReachable
                ? 'כבוי · שום הודעה פרטית לא נשמרת'
                : 'צריך טלפון או שולח מקושר כדי לזהות את הצ׳אט'}
          </Text>
          {context.dmSummary ? <Text style={styles.contextLine}>{context.dmSummary}</Text> : null}
          {context.proposedCommitmentCount > 0 ? (
            <Pressable onPress={() => router.push('/commitments' as Href)} accessibilityRole="link">
              <Text style={styles.commitmentsLink}>{context.proposedCommitmentCount} התחייבויות לאישור ›</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {context && context.emailThreads.length > 0 ? (
        <View style={styles.contextCard}>
          <Text style={styles.contextTitle}>אימיילים</Text>
          {context.emailThreads.slice(0, 3).map((t) => (
            <Pressable
              key={t.id}
              disabled={!t.gmailUrl}
              onPress={() => t.gmailUrl && void Linking.openURL(t.gmailUrl).catch(() => Alert.alert('שגיאה', 'לא ניתן לפתוח את Gmail'))}
              accessibilityRole="link"
              accessibilityLabel={`פתח ב-Gmail: ${t.subject}`}
            >
              <Text style={styles.contextLine} numberOfLines={1}>{shortDate(t.date)} · {t.subject}</Text>
              {t.snippet ? <Text style={styles.contextMuted} numberOfLines={2}>{t.snippet}</Text> : null}
            </Pressable>
          ))}
        </View>
      ) : null}

      {context ? (
        <View style={styles.contextCard}>
          <View style={styles.captureRow}>
            <Text style={styles.contextTitle}>הקלטות קוליות</Text>
            <Pressable
              onPress={() => router.push(`/record?personId=${encodeURIComponent(id)}&personName=${encodeURIComponent(name)}` as Href)}
              accessibilityRole="button"
              hitSlop={8}
            >
              <Text style={styles.commitmentsLink}>הקלט שיחה</Text>
            </Pressable>
          </View>
          {context.voiceRecordings.length === 0 ? <Text style={styles.contextMuted}>עוד אין הקלטות</Text> : null}
          {context.voiceRecordings.map((r) => (
            <Pressable
              key={r.id}
              disabled={!r.meetingId || r.status !== 'completed'}
              onPress={() => r.meetingId && router.push(`/meeting/${r.meetingId}` as Href)}
              accessibilityRole="link"
            >
              <Text style={styles.contextLine} numberOfLines={1}>
                {shortDate(r.createdAt)} · {durationLabel(r.duration)} · {r.status === 'completed' ? r.topic ?? 'הקלטה' : r.status === 'failed' ? 'הניתוח נכשל' : 'בעיבוד…'}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </>
  )

  const mergeBlock = (
    <>
      <Pressable
        onPress={() => setMergeOpen((v) => !v)}
        style={styles.secondaryBtn}
        accessibilityRole="button"
        accessibilityState={{ expanded: mergeOpen }}
        accessibilityLabel={`מזג את ${name} עם איש קשר אחר`}
      >
        <Text style={styles.secondaryText}>{mergeOpen ? 'סגור מיזוג' : 'מזג עם איש קשר אחר'}</Text>
      </Pressable>
      {mergeOpen && token ? (
        <PersonMergePanel token={token} personId={id} personName={name} onMerged={() => router.back()} />
      ) : null}
    </>
  )

  // Arriving from the review queue's "מזג": the merge search comes first.
  const detailsTab = (
    <>
      {mergeParam ? mergeBlock : null}

      <PersonFormFields form={form} onChange={patchForm} options={options} />

      {token ? <PersonAliasesEditor token={token} personId={id} /> : null}

      <View style={styles.blockHeader}>
        <Text style={styles.sectionTitle}>פרויקטים ({linkedProjects.length})</Text>
        <Pressable
          onPress={openProjectPicker}
          style={styles.linkHit}
          accessibilityRole="button"
          accessibilityState={{ expanded: projectPickerOpen }}
        >
          <Text style={styles.commitmentsLink}>{projectPickerOpen ? 'סגור' : '+ שייך לפרויקט'}</Text>
        </Pressable>
      </View>
      {projectPickerOpen ? (
        <EntityPicker
          options={(allProjects ?? [])
            .filter((p) => !linkedProjects.some((linked) => linked.id === p.id))
            .map((p) => ({ id: p.id, name: p.name, subtitle: p.worldName, color: p.color ?? '#38bdf8' }))}
          placeholder="חיפוש פרויקט..."
          emptyLabel="לא נמצא פרויקט"
          loading={allProjects === null}
          disabled={projectBusy}
          onPick={(projectId) => void onAddToProject(projectId)}
        />
      ) : null}
      {linkedProjects.length === 0 ? (
        <Text style={styles.contextMuted}>לא משויך לפרויקטים</Text>
      ) : (
        linkedProjects.map((p) => (
          <View key={p.id} style={styles.projectRow}>
            <Pressable
              onPress={() => router.push(`/project/${p.id}` as Href)}
              style={styles.projectLink}
              accessibilityRole="link"
              accessibilityLabel={`פרויקט ${p.name}`}
            >
              <View style={[styles.projectDot, { backgroundColor: p.color ?? '#38bdf8' }]} />
              <Text style={styles.projectName} numberOfLines={1}>{p.name}</Text>
            </Pressable>
            <Pressable
              onPress={() => void onRemoveFromProject(p.id)}
              disabled={projectBusy}
              style={styles.removeHit}
              accessibilityRole="button"
              accessibilityLabel={`הסר שיוך לפרויקט ${p.name}`}
            >
              <Text style={styles.removeText}>✕</Text>
            </Pressable>
          </View>
        ))
      )}

      {mergeParam ? null : mergeBlock}

      <Pressable onPress={onDelete} style={styles.deleteBtn} accessibilityRole="button">
        <Text style={styles.deleteText}>מחק איש קשר</Text>
      </Pressable>
    </>
  )

  const historyTab = (
    <>
      {meetings.length === 0 && meetingNotes.length === 0 ? (
        <Text style={styles.emptyNote}>עוד לא היו פגישות עם איש הקשר הזה.</Text>
      ) : null}
      {meetingNotes.length > 0 ? (
        <>
          <Text style={styles.sectionTitle}>סיכומי ישיבות ({meetingNotes.length})</Text>
          <MeetingNotesList
            notes={meetingNotes}
            onOpenMeeting={(meetingId) => router.push(`/meeting/${meetingId}` as Href)}
          />
        </>
      ) : null}
      {meetings.length > 0 ? (
        <>
          <Text style={styles.sectionTitle}>פגישות ({meetings.length})</Text>
          <RelatedMeetingRows
            meetings={meetings}
            onOpen={(meetingId) => router.push(`/meeting/${meetingId}` as Href)}
          />
        </>
      ) : null}
    </>
  )

  return (
    <FormSheetScaffold
      title="פרטי איש קשר"
      onSave={() => void onSave()}
      saving={saving}
      saveDisabled={!form.name.trim()}
    >
      {error ? <Text style={styles.error}>{error}</Text> : null}

      <Text style={styles.personName}>{name}</Text>
      {form.role || form.company ? (
        <Text style={styles.personSub}>{[form.role, form.company].filter(Boolean).join(' · ')}</Text>
      ) : null}

      {(meetingCount > 0 || taskCount > 0) && (
        <View style={styles.stats}>
          {meetingCount > 0 ? (
            <Text style={styles.statText}>{meetingCount} פגישות</Text>
          ) : null}
          {taskCount > 0 ? (
            <Text style={styles.statText}>{taskCount} משימות</Text>
          ) : null}
        </View>
      )}

      {tel || mail || linkedin ? (
        <View style={styles.actionsRow}>
          {tel ? (
            <Pressable onPress={() => openExternal(tel)} style={styles.actionBtn} accessibilityRole="link">
              <Text style={styles.actionText}>התקשר</Text>
            </Pressable>
          ) : null}
          {mail ? (
            <Pressable onPress={() => openExternal(mail)} style={styles.actionBtn} accessibilityRole="link">
              <Text style={styles.actionText}>שלח מייל</Text>
            </Pressable>
          ) : null}
          {linkedin ? (
            <Pressable onPress={() => openExternal(linkedin)} style={styles.actionBtn} accessibilityRole="link">
              <Text style={styles.actionText}>LinkedIn</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <View style={styles.tabs} accessibilityRole="tablist">
        {TABS.map((t) => {
          const active = tab === t.key
          return (
            <Pressable
              key={t.key}
              onPress={() => setTab(t.key)}
              style={[styles.tab, active && styles.tabActive]}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
            >
              <Text style={[styles.tabText, active && styles.tabTextActive]}>{t.label}</Text>
            </Pressable>
          )
        })}
      </View>

      {tab === 'meeting' ? meetingTab : tab === 'details' ? detailsTab : historyTab}
      <OptionPickerSheet
        visible={statusTask !== null}
        title={statusTask ? `שינוי סטטוס · ${statusTask.title}` : 'שינוי סטטוס'}
        options={STATUSES.map((key) => ({ id: key, label: STATUS_LABELS[key] ?? key }))}
        selected={statusTask?.status ? [statusTask.status] : []}
        searchPlaceholder="חיפוש סטטוס…"
        onChange={(ids) => {
          if (statusTask && ids[0]) applyTaskStatus(statusTask, ids[0])
        }}
        onClose={() => setStatusTask(null)}
      />
    </FormSheetScaffold>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  stats: {
    flexDirection: 'row-reverse',
    gap: 16,
    marginBottom: 8,
    paddingVertical: 8,
  },
  statText: { color: colors.textMuted, fontSize: 13, writingDirection: 'rtl' },
  owedBlock: { gap: 4, marginBottom: 8 },
  contextCard: {
    backgroundColor: colors.surfaceCard,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 12,
    gap: 6,
    marginBottom: 8,
  },
  contextHeader: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  contextTitle: { color: colors.textMuted, fontSize: 12, fontWeight: '600', writingDirection: 'rtl' },
  warmth: { fontSize: 12, fontWeight: '600', writingDirection: 'rtl' },
  cooling: { color: '#facc15' },
  warming: { color: colors.success },
  recommendation: {
    color: colors.text,
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'right',
    writingDirection: 'rtl',
    borderRightWidth: 3,
    borderRightColor: colors.accent,
    paddingRight: 8,
  },
  traitLine: { textAlign: 'right', writingDirection: 'rtl', lineHeight: 22 },
  traitLabel: { color: colors.text, fontSize: 15, fontWeight: '600', writingDirection: 'rtl' },
  traitButton: { minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: 8, backgroundColor: colors.accent, marginTop: 8 },
  traitButtonText: { color: '#0e1626', fontSize: 15, fontWeight: '700' },
  detailRow: { minHeight: 44, flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  countPill: { color: colors.textMuted, backgroundColor: 'rgba(255,255,255,0.05)', borderRadius: 99, paddingHorizontal: 8, paddingVertical: 2, overflow: 'hidden', fontVariant: ['tabular-nums'] },
  traitGroup: { gap: 2, marginTop: 8 },
  contextLine: { color: colors.text, fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  contextMuted: { color: colors.textMuted, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
  captureRow: { flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between' },
  commitmentsLink: { color: colors.accent, fontSize: 13, textAlign: 'right', writingDirection: 'rtl', marginTop: 4 },
  chart: { height: 64, flexDirection: 'row', alignItems: 'stretch', gap: 3, marginVertical: 4 },
  zeroLine: { position: 'absolute', left: 0, right: 0, top: 31, height: 1, backgroundColor: colors.border },
  barSlot: { flex: 1, position: 'relative' },
  bar: { position: 'absolute', left: 1, right: 1, borderRadius: 2 },
  pointRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8, minHeight: 36 },
  pointDate: { color: colors.textMuted, fontSize: 12, width: 36, textAlign: 'right' },
  pointTitle: { flex: 1, color: colors.text, fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  pointScore: { color: colors.textMuted, fontSize: 12 },
  pointSentiment: { fontSize: 13, fontWeight: '700', width: 52, textAlign: 'left' },
  personName: { color: colors.text, fontSize: 20, fontWeight: '700', textAlign: 'right', writingDirection: 'rtl' },
  personSub: { color: colors.textMuted, fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  actionsRow: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8, marginBottom: 4 },
  actionBtn: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: { color: colors.text, fontSize: 14, writingDirection: 'rtl' },
  tabs: {
    flexDirection: 'row-reverse',
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    marginBottom: 8,
  },
  tab: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabActive: { borderBottomColor: colors.accent },
  tabText: { color: colors.textNav, fontSize: 14, writingDirection: 'rtl' },
  tabTextActive: { color: colors.accent, fontWeight: '700' },
  summaryRow: { flexDirection: 'row-reverse', gap: 8, marginBottom: 4 },
  summaryCard: {
    flex: 1,
    minHeight: 56,
    backgroundColor: colors.surfaceCard,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.card,
    paddingHorizontal: 12,
    paddingVertical: 8,
    justifyContent: 'center',
  },
  summaryCardLate: { borderColor: colors.coral },
  summaryLabel: { color: colors.textNav, fontSize: 11, textAlign: 'right', writingDirection: 'rtl' },
  summaryCount: { fontSize: 24, fontWeight: '700', textAlign: 'right', fontVariant: ['tabular-nums'] },
  summaryLate: { color: colors.coral, fontSize: 10, textAlign: 'right', writingDirection: 'rtl' },
  emptyNote: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'center',
    writingDirection: 'rtl',
    paddingVertical: 12,
  },
  linkHit: { minHeight: 44, justifyContent: 'center' },
  sectionTitle: {
    color: colors.textFaint,
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 12,
  },
  blockHeader: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  projectRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    minHeight: 48,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  projectLink: { flex: 1, flexDirection: 'row-reverse', alignItems: 'center', gap: 10, minHeight: 48 },
  projectDot: { width: 10, height: 10, borderRadius: 5 },
  projectName: { flex: 1, color: colors.text, fontSize: 14, textAlign: 'right', writingDirection: 'rtl' },
  removeHit: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  removeText: { color: colors.textNav, fontSize: 16 },
  secondaryBtn: {
    marginTop: 20,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceRaised,
  },
  secondaryText: { color: colors.text, fontSize: 15, writingDirection: 'rtl' },
  error: { color: colors.error, textAlign: 'center', writingDirection: 'rtl', paddingVertical: 4 },
  deleteBtn: {
    marginTop: 24,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
    backgroundColor: colors.danger,
  },
  deleteText: { color: colors.dangerText, fontSize: 16, fontWeight: '600', writingDirection: 'rtl' },
  personTaskRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
  },
  personTaskCheck: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  personCheckIcon: { color: colors.accent, fontSize: 20, fontWeight: '600' },
  personTaskBody: { flex: 1, minHeight: 44, justifyContent: 'center' },
  statusChip: {
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusChipText: { fontSize: 11, fontWeight: '600', writingDirection: 'rtl' },
})
