import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native'
import { Text, TextInput } from '../../components/Text'
import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker'
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router'
import { FormSheetScaffold } from '../../components/FormSheetScaffold'
import { ConversationAnalysis } from '../../components/ConversationAnalysis'
import { CircleSection } from '../../components/CircleSection'
import { MeetingTopicsSection } from '../../components/MeetingTopicsSection'
import { OptionPickerSheet } from '../../components/OptionPickerSheet'
import { useAuth } from '../../lib/auth'
import {
  createTask,
  deleteMeeting,
  fetchMeetingTypes,
  fetchPeople,
  fetchProjects,
  fetchSelfPerson,
  toggleTaskDone,
  updateSeriesNotes,
  type MobileMeetingType,
  type MobilePerson,
  type MobileProject,
  type MobileTask,
} from '../../lib/data'
import {
  attachMeetingPerson,
  createMeetingFull,
  detachMeetingPerson,
  fetchMeetingAnalysisStatus,
  fetchMeetingFull,
  fetchMeetingInsight,
  fetchMeetingPrep,
  fetchMeetingTasks,
  fetchSeriesDetail,
  updateMeetingFull,
  type MobileMeetingFull,
  type MobileMeetingInsight,
  type MobileMeetingPrep,
  type MobileSeriesDetail,
} from '../../lib/data-meetings'
import {
  buildMeetingUpdateInput,
  buildMeetingWriteInput,
  meetingFormFromRow,
  type MeetingFormValues,
} from '../../lib/meeting-form'
import {
  DAYS_HE,
  NO_DATE,
  dayKey,
  formatDuration,
  parseDayKey,
  weekdayName,
} from '../../lib/meeting-time'
import { colors, PRIORITY_COLOR, radius } from '../../lib/theme'

const TYPE_FALLBACK_COLOR = '#8b5cf6'
const SOURCE_LABEL: Record<string, string> = { google: 'Google', apple: 'Apple' }
const SOURCE_COLOR: Record<string, string> = { google: '#4285f4', apple: '#7a89ab' }
const PREP_PREVIEW_LINES = 8
const SERIES_PREVIEW = 8

function formatDateLabel(value: string): string {
  const date = parseDayKey(value)
  if (!date) return value
  return date.toLocaleDateString('he-IL', {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

function shortDate(value: string): string {
  const date = parseDayKey(value)
  return date ? date.toLocaleDateString('he-IL') : value
}

function parseTimeInput(value: string): { h: number; m: number } {
  const [h, m] = (value || '09:00').split(':').map(Number)
  return { h: Number.isFinite(h) ? (h as number) : 9, m: Number.isFinite(m) ? (m as number) : 0 }
}

function toTimeInput(h: number, m: number): string {
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

type PickerKey = 'project' | 'type' | 'people' | null

/**
 * Meeting sheet. `id === 'new'` is an empty form that creates on save (optional `title`,
 * `date`, `projectId` params prefill it); any other id is the meeting's detail + edit form.
 */
export default function MeetingDetailScreen() {
  const params = useLocalSearchParams<{
    id: string
    title?: string
    date?: string
    projectId?: string
  }>()
  const id = firstParam(params.id)
  const isNew = !id || id === 'new'
  const { token } = useAuth()
  const router = useRouter()

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [row, setRow] = useState<MobileMeetingFull | null>(null)
  const [form, setForm] = useState<MeetingFormValues>(() => meetingFormFromRow({}))
  const [peopleIds, setPeopleIds] = useState<string[]>([])
  const [peopleBusy, setPeopleBusy] = useState(false)

  const [people, setPeople] = useState<MobilePerson[]>([])
  const [selfId, setSelfId] = useState<string | null>(null)
  const [projects, setProjects] = useState<MobileProject[]>([])
  const [meetingTypes, setMeetingTypes] = useState<MobileMeetingType[]>([])

  const [tasks, setTasks] = useState<MobileTask[]>([])
  const [quickTask, setQuickTask] = useState('')
  const [addingTask, setAddingTask] = useState(false)

  const [prep, setPrep] = useState<MobileMeetingPrep | null>(null)
  const [prepExpanded, setPrepExpanded] = useState(false)
  const [insight, setInsight] = useState<MobileMeetingInsight | null>(null)
  const [hasAnalysis, setHasAnalysis] = useState(false)

  const [series, setSeries] = useState<MobileSeriesDetail | null>(null)
  const [rollingNotes, setRollingNotes] = useState('')
  const savedRollingNotes = useRef('')

  const [showAllInstances, setShowAllInstances] = useState(false)
  const [picker, setPicker] = useState<PickerKey>(null)
  const [datePickerOpen, setDatePickerOpen] = useState(false)
  const [timePickerOpen, setTimePickerOpen] = useState(false)
  const loadedOnce = useRef(false)

  const patchForm = (patch: Partial<MeetingFormValues>) => setForm((prev) => ({ ...prev, ...patch }))

  const titleParam = firstParam(params.title)
  const dateParam = firstParam(params.date)
  const projectIdParam = firstParam(params.projectId)

  const load = useCallback(async () => {
    if (!token) return
    setLoading(true)
    setError(null)
    try {
      // Reference lists never block the form: a failed one just leaves its picker empty.
      const [contacts, projectList, typeList, self] = await Promise.all([
        fetchPeople(token).catch(() => [] as MobilePerson[]),
        fetchProjects(token).catch(() => [] as MobileProject[]),
        fetchMeetingTypes(token).catch(() => [] as MobileMeetingType[]),
        fetchSelfPerson(token).catch(() => null),
      ])
      setPeople(contacts)
      setProjects(projectList)
      setMeetingTypes(typeList)
      setSelfId(self?.id ?? null)

      if (isNew || !id) {
        setForm({
          ...meetingFormFromRow({}),
          title: titleParam ?? '',
          date: dateParam && parseDayKey(dateParam) ? dateParam.slice(0, 10) : dayKey(new Date()),
          projectId: projectIdParam ?? null,
        })
        loadedOnce.current = true
        return
      }

      const meeting = await fetchMeetingFull(token, id)
      if (!meeting) {
        setError('הפגישה לא נמצאה')
        return
      }
      setRow(meeting)
      setForm(meetingFormFromRow(meeting))
      setPeopleIds(meeting.peopleIds ?? [])

      // Secondary cards: each one is optional, so a failure only hides that card.
      const [taskList, prepRes, insightRes, analysisStatus, seriesRes] = await Promise.all([
        fetchMeetingTasks(token, id).catch(() => [] as MobileTask[]),
        fetchMeetingPrep(token, id).catch(() => null),
        fetchMeetingInsight(token, id).catch(() => null),
        fetchMeetingAnalysisStatus(token, id).catch(() => null),
        meeting.seriesId ? fetchSeriesDetail(token, meeting.seriesId).catch(() => null) : Promise.resolve(null),
      ])
      setTasks(taskList)
      setPrep(prepRes)
      setInsight(insightRes)
      setHasAnalysis(analysisStatus === 'completed')
      setSeries(seriesRes)
      setRollingNotes(seriesRes?.rollingNotes ?? '')
      savedRollingNotes.current = seriesRes?.rollingNotes ?? ''
      loadedOnce.current = true
    } catch (err) {
      setError(errorMessage(err, 'טעינה נכשלה'))
    } finally {
      setLoading(false)
    }
  }, [token, id, isNew, titleParam, dateParam, projectIdParam])

  useEffect(() => {
    void load()
  }, [load])

  /** Tasks and attendees only — the form keeps whatever is being edited. */
  const refreshLinked = useCallback(async () => {
    if (!token || !id || isNew) return
    try {
      const [meeting, taskList, contacts] = await Promise.all([
        fetchMeetingFull(token, id),
        fetchMeetingTasks(token, id),
        fetchPeople(token),
      ])
      if (meeting) setPeopleIds(meeting.peopleIds ?? [])
      setTasks(taskList)
      setPeople(contacts)
    } catch {
      // Keep what is on screen; the next focus tries again.
    }
  }, [token, id, isNew])

  // Coming back from a task or a contact sheet: pick up what changed there.
  useFocusEffect(
    useCallback(() => {
      if (!loadedOnce.current) return
      void refreshLinked()
    }, [refreshLinked]),
  )

  const peopleById = useMemo(() => new Map(people.map((p) => [p.id, p])), [people])
  const pickablePeople = useMemo(() => people.filter((p) => p.id !== selfId), [people, selfId])
  const project = form.projectId ? projects.find((p) => p.id === form.projectId) ?? null : null
  const meetingType = form.typeId ? meetingTypes.find((t) => t.id === form.typeId) ?? null : null

  const onPickDate = (event: DateTimePickerEvent, picked?: Date) => {
    if (Platform.OS !== 'ios') setDatePickerOpen(false)
    if (event.type === 'dismissed' || !picked) return
    patchForm({ date: dayKey(picked) })
  }

  const onPickTime = (event: DateTimePickerEvent, picked?: Date) => {
    if (Platform.OS !== 'ios') setTimePickerOpen(false)
    if (event.type === 'dismissed' || !picked) return
    patchForm({ time: toTimeInput(picked.getHours(), picked.getMinutes()) })
  }

  const setRecurring = (value: string | null) => {
    if (!value) {
      patchForm({ recurring: null })
      return
    }
    // Default the weekday to the meeting's own day when it is one of the offered days.
    const own = weekdayName(form.date)
    patchForm({
      recurring: value,
      recurrenceDay: form.recurrenceDay ?? (own && DAYS_HE[own] ? own : 'Monday'),
    })
  }

  const onSave = async () => {
    if (!token) return
    if (!form.title.trim()) {
      setError('צריך כותרת לפגישה')
      return
    }
    if (!form.date) {
      setError('צריך תאריך')
      return
    }
    setSaving(true)
    setError(null)
    try {
      if (isNew || !id) {
        await createMeetingFull(token, { ...buildMeetingWriteInput(form), peopleIds })
        router.back()
        return
      }
      const result = await updateMeetingFull(token, buildMeetingUpdateInput(id, form))
      if (series && rollingNotes !== savedRollingNotes.current) {
        await updateSeriesNotes(token, series.id, rollingNotes)
        savedRollingNotes.current = rollingNotes
      }
      if (result.notionSync && !result.notionSync.ok) {
        setError('נשמר, אבל העדכון ל-Notion נכשל')
        // Leave after a beat so the message is seen.
        setTimeout(() => router.back(), 1200)
        return
      }
      router.back()
    } catch (err) {
      setError(errorMessage(err, 'שמירה נכשלה'))
    } finally {
      setSaving(false)
    }
  }

  const onDelete = () => {
    Alert.alert('מחיקת פגישה', 'למחוק את הפגישה? הפעולה לא ניתנת לביטול.', [
      { text: 'ביטול', style: 'cancel' },
      {
        text: 'מחק',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            if (!token || !id) return
            try {
              await deleteMeeting(token, id)
              router.back()
            } catch {
              setError('מחיקה נכשלה')
            }
          })()
        },
      },
    ])
  }

  /** A new meeting collects attendees locally; an existing one attaches / detaches right away. */
  const onPeopleChange = async (nextIds: string[]) => {
    if (isNew || !id) {
      setPeopleIds(nextIds)
      return
    }
    if (!token || peopleBusy) return
    const added = nextIds.filter((pid) => !peopleIds.includes(pid))
    const removed = peopleIds.filter((pid) => !nextIds.includes(pid))
    if (added.length === 0 && removed.length === 0) return
    setPeopleBusy(true)
    setError(null)
    try {
      for (const personId of added) await attachMeetingPerson(token, id, { personId })
      for (const personId of removed) await detachMeetingPerson(token, id, personId)
      setPeopleIds(nextIds)
    } catch (err) {
      setError(errorMessage(err, 'עדכון המשתתפים נכשל'))
      void refreshLinked()
    } finally {
      setPeopleBusy(false)
    }
  }

  const removePerson = (personId: string) => {
    void onPeopleChange(peopleIds.filter((pid) => pid !== personId))
  }

  const onToggleTask = async (taskId: string) => {
    if (!token) return
    // Optimistic: flip now, flip back if the server refuses.
    const flip = (list: MobileTask[]): MobileTask[] =>
      list.map((t) => (t.id === taskId ? { ...t, done: !t.done, status: t.done ? 'not_started' : 'done' } : t))
    setTasks(flip)
    try {
      await toggleTaskDone(token, taskId)
    } catch {
      setTasks(flip)
      setError('עדכון המשימה נכשל')
    }
  }

  const onQuickTask = async () => {
    const title = quickTask.trim()
    if (!token || !id || isNew || !title || addingTask) return
    setAddingTask(true)
    setError(null)
    try {
      const created = await createTask(token, {
        title,
        meetingId: id,
        projectId: row?.projectId ?? null,
        assigneeId: null,
        dueDate: null,
        priority: 'medium',
      })
      setTasks((prev) => [...prev, created])
      setQuickTask('')
    } catch (err) {
      setError(errorMessage(err, 'יצירת המשימה נכשלה'))
    } finally {
      setAddingTask(false)
    }
  }

  const openNewTask = () => {
    if (!id || isNew) return
    const taskParams: Record<string, string> = { meetingId: id }
    if (row?.projectId) taskParams.projectId = row.projectId
    router.push({ pathname: '/task/new', params: taskParams } as unknown as Href)
  }

  const openUrl = (url: string) => {
    if (!/^https?:\/\//i.test(url)) return
    void Linking.openURL(url).catch(() => setError('לא ניתן לפתוח את הקישור'))
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    )
  }

  // Nothing to edit: the meeting could not be loaded.
  if (!isNew && !row) {
    return (
      <FormSheetScaffold title="פרטי פגישה" cancelLabel="סגור">
        <Text style={styles.error}>{error ?? 'הפגישה לא נמצאה'}</Text>
        <Pressable onPress={() => void load()} style={styles.secondaryBtn} accessibilityRole="button">
          <Text style={styles.secondaryBtnText}>נסה שוב</Text>
        </Pressable>
      </FormSheetScaffold>
    )
  }

  const { h, m } = parseTimeInput(form.time)
  const timeDate = new Date()
  timeDate.setHours(h, m, 0, 0)

  const hasDate = Boolean(form.date) && form.date !== NO_DATE
  const duration = row && hasDate ? formatDuration(form.date, form.time, row.endTime) : ''
  const location = row?.location?.trim() || ''
  const locationIsLink = /^https?:\/\//i.test(location)
  const typeColor = meetingType?.color ?? TYPE_FALLBACK_COLOR
  const weekdayOptions = Object.entries(DAYS_HE)
  const customWeekday = form.recurrenceDay && !DAYS_HE[form.recurrenceDay] ? form.recurrenceDay : null
  const customRecurring = form.recurring && form.recurring !== 'weekly' ? form.recurring : null
  const openTasks = tasks.filter((t) => !t.done).length
  const notionNotes = row?.meetingNotes ?? []
  const calendarColor = row?.calendarSource ? SOURCE_COLOR[row.calendarSource] ?? colors.textNav : colors.textNav

  const analysisBlock =
    !isNew && id ? (
      <View>
        {insight ? <InsightCard insight={insight} /> : null}
        <ConversationAnalysis meetingId={id} onTasksChanged={() => void refreshLinked()} />
      </View>
    ) : null

  return (
    <FormSheetScaffold
      title={isNew ? 'פגישה חדשה' : 'פרטי פגישה'}
      onSave={() => void onSave()}
      saving={saving}
      saveDisabled={!form.title.trim() || !form.date}
    >
      {error ? <Text style={styles.error}>{error}</Text> : null}

      {!isNew && row ? (
        <>
          {/* Badges + metadata, like the web title row */}
          <View style={styles.badgeRow}>
            {form.recurring ? (
              <View style={styles.pill}>
                <Text style={styles.pillText}>↻ {DAYS_HE[form.recurrenceDay ?? ''] ?? 'שבועי'}</Text>
              </View>
            ) : null}
            {meetingType ? (
              <View style={[styles.pill, { backgroundColor: typeColor + '22', borderColor: typeColor + '33' }]}>
                <Text style={[styles.pillText, { color: typeColor }]}>{meetingType.name}</Text>
              </View>
            ) : null}
            {project ? (
              <Pressable
                onPress={() => router.push(`/project/${project.id}` as Href)}
                style={[styles.pill, styles.pillAccent]}
                hitSlop={12}
                accessibilityRole="button"
                accessibilityLabel={`פרויקט ${project.name}`}
              >
                <Text style={[styles.pillText, { color: colors.accent }]}>📁 {project.name}</Text>
              </Pressable>
            ) : null}
            {row.calendarSource ? (
              <View style={[styles.pill, { backgroundColor: calendarColor + '22', borderColor: calendarColor + '33' }]}>
                <Text style={[styles.pillText, { color: calendarColor }]}>
                  {SOURCE_LABEL[row.calendarSource] ?? row.calendarSource}
                </Text>
              </View>
            ) : null}
            {row.source && row.source !== 'calendar' ? (
              <View
                style={[
                  styles.pill,
                  { backgroundColor: TYPE_FALLBACK_COLOR + '22', borderColor: TYPE_FALLBACK_COLOR + '33' },
                ]}
              >
                <Text style={[styles.pillText, { color: TYPE_FALLBACK_COLOR }]}>
                  {row.source === 'notion_note' ? '📝 Notion' : row.source === 'manual' ? '✏️ ידני' : row.source}
                </Text>
              </View>
            ) : null}
          </View>

          <Text style={styles.metaLine}>
            📅 {hasDate ? shortDate(form.date) : 'חסר תאריך'}
            {hasDate ? ` · ${form.time}` : ''}
            {duration ? ` · ${duration}` : ''}
          </Text>
          {location ? (
            <Pressable
              onPress={() =>
                openUrl(locationIsLink ? location : `https://maps.google.com/?q=${encodeURIComponent(location)}`)
              }
              style={styles.locationRow}
              accessibilityRole="link"
              accessibilityLabel={`מיקום ${location}`}
            >
              <Text style={styles.locationText} numberOfLines={2}>
                📍 {location} ↗
              </Text>
            </Pressable>
          ) : null}

          <View style={styles.actionRow}>
            <Pressable
              onPress={() => router.push(`/record?meetingId=${encodeURIComponent(id ?? '')}` as Href)}
              style={[styles.actionBtn, styles.actionBtnPrimary]}
              accessibilityRole="button"
              accessibilityLabel="הקלט פגישה"
            >
              <Text style={styles.actionBtnPrimaryText}>🎙 הקלט פגישה</Text>
            </Pressable>
            <Pressable
              onPress={openNewTask}
              style={styles.actionBtn}
              accessibilityRole="button"
              accessibilityLabel="משימה חדשה לפגישה"
            >
              <Text style={styles.actionBtnText}>+ משימה</Text>
            </Pressable>
          </View>

          {/* Once the conversation has been analysed it leads the page (web: order-first). */}
          {hasAnalysis ? analysisBlock : null}

          {prep ? (
            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <Text style={styles.cardTitle}>הכנה לפגישה</Text>
                <View style={styles.cardHeaderEnd}>
                  <View style={styles.pill}>
                    <Text style={styles.pillText}>🤖 {prep.source === 'agent' ? 'הרלד' : 'תבנית'}</Text>
                  </View>
                  <Text style={styles.faint}>
                    {new Date(prep.updatedAt).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })}
                  </Text>
                </View>
              </View>
              <Text style={styles.bodyText} numberOfLines={prepExpanded ? undefined : PREP_PREVIEW_LINES}>
                {prep.bodyText}
              </Text>
              <Pressable
                onPress={() => setPrepExpanded((v) => !v)}
                style={styles.linkBtn}
                accessibilityRole="button"
              >
                <Text style={styles.linkBtnText}>{prepExpanded ? '‹ צמצם' : 'קרא עוד ›'}</Text>
              </Pressable>
            </View>
          ) : null}
        </>
      ) : null}

      {/* ── Form ───────────────────────────────────────────────────────────── */}
      <Text style={styles.label}>כותרת</Text>
      <TextInput
        value={form.title}
        onChangeText={(title) => patchForm({ title })}
        placeholder="שם הפגישה"
        placeholderTextColor={colors.textFaint}
        style={styles.input}
        textAlign="right"
        autoFocus={isNew}
        accessibilityLabel="כותרת הפגישה"
      />

      <Text style={styles.label}>תאריך</Text>
      <Pressable
        onPress={() => setDatePickerOpen(true)}
        style={[styles.input, styles.fieldBtn]}
        accessibilityRole="button"
        accessibilityLabel={hasDate ? `תאריך ${formatDateLabel(form.date)}` : 'בחר תאריך'}
      >
        <Text style={[styles.fieldText, !hasDate && styles.fieldPlaceholder]}>
          {hasDate ? formatDateLabel(form.date) : form.date === NO_DATE ? 'חסר תאריך — בחר תאריך' : 'בחר תאריך'}
        </Text>
      </Pressable>
      {datePickerOpen ? (
        <DateTimePicker
          value={(hasDate ? parseDayKey(form.date) : null) ?? new Date()}
          mode="date"
          display={Platform.OS === 'ios' ? 'inline' : 'default'}
          onChange={onPickDate}
          themeVariant="dark"
        />
      ) : null}
      {datePickerOpen && Platform.OS === 'ios' ? (
        <Pressable onPress={() => setDatePickerOpen(false)} style={styles.pickerDone}>
          <Text style={styles.pickerDoneText}>סיום</Text>
        </Pressable>
      ) : null}

      <Text style={styles.label}>שעה</Text>
      <Pressable
        onPress={() => setTimePickerOpen(true)}
        style={[styles.input, styles.fieldBtn]}
        accessibilityRole="button"
        accessibilityLabel={`שעה ${form.time}`}
      >
        <Text style={styles.fieldText}>{form.time}</Text>
      </Pressable>
      {timePickerOpen ? (
        <DateTimePicker
          value={timeDate}
          mode="time"
          display={Platform.OS === 'ios' ? 'spinner' : 'default'}
          onChange={onPickTime}
          themeVariant="dark"
        />
      ) : null}
      {timePickerOpen && Platform.OS === 'ios' ? (
        <Pressable onPress={() => setTimePickerOpen(false)} style={styles.pickerDone}>
          <Text style={styles.pickerDoneText}>סיום</Text>
        </Pressable>
      ) : null}

      {row?.notionPageId ? (
        <Text style={styles.notionHint}>מסונכרן עם Notion — שינוי כותרת או תאריך יעודכן גם שם</Text>
      ) : null}

      <Text style={styles.label}>חוזרת?</Text>
      <View style={styles.chips}>
        <Chip label="לא חוזרת" active={!form.recurring} onPress={() => setRecurring(null)} />
        <Chip label="שבועית" active={form.recurring === 'weekly'} onPress={() => setRecurring('weekly')} />
        {/* A cadence the form does not offer (set elsewhere) is kept as is until changed. */}
        {customRecurring ? <Chip label={customRecurring} active onPress={() => {}} /> : null}
      </View>

      {form.recurring ? (
        <>
          <Text style={styles.label}>יום בשבוע</Text>
          <View style={styles.chips}>
            {weekdayOptions.map(([value, label]) => (
              <Chip
                key={value}
                label={label}
                active={form.recurrenceDay === value}
                onPress={() => patchForm({ recurrenceDay: value })}
              />
            ))}
            {customWeekday ? <Chip label={customWeekday} active onPress={() => {}} /> : null}
          </View>
        </>
      ) : null}

      <Text style={styles.label}>פרויקט</Text>
      <Pressable
        onPress={() => setPicker('project')}
        style={[styles.input, styles.fieldBtn]}
        accessibilityRole="button"
        accessibilityLabel={project ? `פרויקט ${project.name}` : 'בחר פרויקט'}
      >
        <Text style={[styles.fieldText, !project && styles.fieldPlaceholder]}>
          {project ? project.name : form.projectId ? 'פרויקט לא זמין' : 'ללא פרויקט'}
        </Text>
      </Pressable>

      <Text style={styles.label}>סוג פגישה</Text>
      <Pressable
        onPress={() => setPicker('type')}
        style={[styles.input, styles.fieldBtn]}
        accessibilityRole="button"
        accessibilityLabel={meetingType ? `סוג פגישה ${meetingType.name}` : 'בחר סוג פגישה'}
      >
        <Text style={[styles.fieldText, !meetingType && styles.fieldPlaceholder]}>
          {meetingType ? meetingType.name : form.typeId ? 'סוג לא זמין' : 'ללא סוג'}
        </Text>
      </Pressable>

      {/* ── Attendees ──────────────────────────────────────────────────────── */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>
            משתתפים{peopleIds.length > 0 ? ` (${peopleIds.length})` : ''}
          </Text>
          <Pressable
            onPress={() => setPicker('people')}
            disabled={peopleBusy}
            style={styles.linkBtn}
            accessibilityRole="button"
            accessibilityLabel="הוסף משתתף"
          >
            {peopleBusy ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Text style={styles.linkBtnText}>+ הוסף</Text>
            )}
          </Pressable>
        </View>
        {peopleIds.length === 0 ? (
          <Text style={styles.muted}>{isNew ? 'עדיין אין משתתפים' : 'עדיין אין משתתפים בפגישה'}</Text>
        ) : null}
        {peopleIds.map((pid) => {
          const person = peopleById.get(pid)
          const name = person?.name ?? 'איש קשר'
          const color = person?.color ?? colors.accent
          const sub = [person?.role, person?.company].filter(Boolean).join(' · ')
          return (
            <View key={pid} style={styles.personRow}>
              <Pressable
                onPress={() => router.push(`/person/${pid}` as Href)}
                style={styles.personMain}
                accessibilityRole="button"
                accessibilityLabel={`פתח את ${name}`}
              >
                <View style={[styles.avatar, { backgroundColor: color + '22', borderColor: color + '33' }]}>
                  <Text style={[styles.avatarText, { color }]}>{name.slice(0, 1)}</Text>
                </View>
                <View style={styles.personTextCol}>
                  <Text style={styles.personName} numberOfLines={1}>
                    {name}
                  </Text>
                  {sub ? (
                    <Text style={styles.faint} numberOfLines={1}>
                      {sub}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
              <Pressable
                onPress={() => removePerson(pid)}
                disabled={peopleBusy}
                style={styles.iconBtn}
                accessibilityRole="button"
                accessibilityLabel={`הסר את ${name}`}
              >
                <Text style={styles.iconBtnText}>×</Text>
              </Pressable>
            </View>
          )
        })}
      </View>

      <Text style={styles.label}>הערות</Text>
      <TextInput
        value={form.notes}
        onChangeText={(notes) => patchForm({ notes })}
        placeholder="אג'נדה, הערות..."
        placeholderTextColor={colors.textFaint}
        style={[styles.input, styles.multiline]}
        textAlign="right"
        multiline
        accessibilityLabel="הערות לפגישה"
      />

      {!isNew && row ? (
        <>
          {/* ── Tasks ──────────────────────────────────────────────────────── */}
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Text style={styles.cardTitle}>
                פעולות שהוחלטו ({tasks.length}){tasks.length > 0 && openTasks > 0 ? ` · ${openTasks} פתוחות` : ''}
              </Text>
              <Pressable onPress={openNewTask} style={styles.linkBtn} accessibilityRole="button">
                <Text style={styles.linkBtnText}>+ משימה מלאה</Text>
              </Pressable>
            </View>

            {tasks.length === 0 ? <Text style={styles.muted}>עדיין אין פעולות שהוחלטו</Text> : null}

            {tasks.map((t) => {
              const assignee = t.assigneeId ? peopleById.get(t.assigneeId) : undefined
              const due = t.dueDate ? shortDate(t.dueDate.slice(0, 10)) : ''
              const who = t.assigneeId === selfId && selfId ? 'אני' : assignee?.name ?? ''
              const sub = [due, who].filter(Boolean).join(' · ')
              return (
                <View key={t.id} style={styles.taskRow}>
                  <Pressable
                    onPress={() => void onToggleTask(t.id)}
                    style={styles.checkHit}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: t.done }}
                    accessibilityLabel={t.done ? `בטל סימון: ${t.title}` : `סמן כבוצע: ${t.title}`}
                  >
                    <View style={[styles.checkbox, t.done && styles.checkboxChecked]}>
                      {t.done ? <Text style={styles.checkmark}>✓</Text> : null}
                    </View>
                  </Pressable>
                  <Pressable
                    onPress={() => router.push(`/task/${t.id}` as Href)}
                    style={styles.taskMain}
                    accessibilityRole="button"
                    accessibilityLabel={`ערוך משימה: ${t.title}`}
                  >
                    <Text style={[styles.taskTitle, t.done && styles.taskTitleDone]}>{t.title}</Text>
                    {sub ? (
                      <Text style={styles.faint} numberOfLines={1}>
                        {sub}
                      </Text>
                    ) : null}
                  </Pressable>
                  <View
                    style={[styles.priorityDot, { backgroundColor: PRIORITY_COLOR[t.priority] ?? colors.textFaint }]}
                  />
                </View>
              )
            })}

            <View style={styles.quickRow}>
              <TextInput
                value={quickTask}
                onChangeText={setQuickTask}
                placeholder="+ הוסף פעולה מהירה…"
                placeholderTextColor={colors.textFaint}
                style={[styles.input, styles.quickInput]}
                textAlign="right"
                returnKeyType="done"
                onSubmitEditing={() => void onQuickTask()}
                editable={!addingTask}
                accessibilityLabel="פעולה מהירה חדשה"
              />
              {quickTask.trim() ? (
                <Pressable
                  onPress={() => void onQuickTask()}
                  disabled={addingTask}
                  style={[styles.quickBtn, addingTask && styles.disabled]}
                  accessibilityRole="button"
                  accessibilityLabel="הוסף פעולה"
                >
                  {addingTask ? (
                    <ActivityIndicator size="small" color={colors.bg} />
                  ) : (
                    <Text style={styles.quickBtnText}>הוסף</Text>
                  )}
                </Pressable>
              ) : null}
            </View>
          </View>

          {!hasAnalysis ? analysisBlock : null}

          {notionNotes.length > 0 ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>סיכום AI (Notion)</Text>
              {notionNotes.map((note) => (
                <View key={note.id} style={styles.noteRow}>
                  <Text style={styles.personName}>{note.title}</Text>
                  {note.snippet || note.bodyText ? (
                    <Text style={styles.bodyText} numberOfLines={6}>
                      {note.snippet || note.bodyText}
                    </Text>
                  ) : null}
                  {note.notionUrl ? (
                    <Pressable
                      onPress={() => openUrl(note.notionUrl!)}
                      style={styles.linkBtn}
                      accessibilityRole="link"
                    >
                      <Text style={styles.linkBtnText}>מדף הפגישה ב-Notion ↗</Text>
                    </Pressable>
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}

          {id ? (
            <MeetingTopicsSection
              meetingId={id}
              meetingTitle={row.title}
              attendees={peopleIds.flatMap((pid) => {
                const p = peopleById.get(pid)
                return p ? [{ id: p.id, name: p.name }] : []
              })}
            />
          ) : null}

          {id && row.seriesId ? <CircleSection seriesId={row.seriesId} meetingId={id} /> : null}

          {/* ── Series: rolling notes + sibling instances ──────────────────── */}
          {series ? (
            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <Text style={styles.cardTitle}>סדרה</Text>
                <View style={styles.cardHeaderEnd}>
                  <View style={styles.pill}>
                    <Text style={styles.pillText}>↻ {series.cadence === 'weekly' ? 'שבועי' : 'סדרה'}</Text>
                  </View>
                  <Text style={styles.faint}>{series.instances.length} מפגשים</Text>
                </View>
              </View>

              <Text style={styles.label}>הערות סדרה (מתגלגלות)</Text>
              <TextInput
                value={rollingNotes}
                onChangeText={setRollingNotes}
                placeholder="הערות מתגלגלות שנשמרות לכל המפגשים בסדרה…"
                placeholderTextColor={colors.textFaint}
                style={[styles.input, styles.multiline]}
                textAlign="right"
                multiline
                accessibilityLabel="הערות סדרה"
              />

              {(showAllInstances ? series.instances : series.instances.slice(0, SERIES_PREVIEW)).map((inst) => {
                const current = inst.id === id
                return (
                  <Pressable
                    key={inst.id}
                    onPress={() => router.push(`/meeting/${inst.id}` as Href)}
                    disabled={current}
                    style={[styles.instanceRow, current && styles.instanceRowCurrent]}
                    accessibilityRole="button"
                    accessibilityLabel={`${inst.title}, ${shortDate(inst.date)}${current ? ', נוכחי' : ''}`}
                  >
                    <Text style={styles.instanceDate}>{shortDate(inst.date)}</Text>
                    <Text style={styles.instanceTitle} numberOfLines={1}>
                      {inst.title}
                    </Text>
                    {current ? <Text style={styles.instanceCurrent}>נוכחי</Text> : null}
                  </Pressable>
                )
              })}
              {series.instances.length > SERIES_PREVIEW ? (
                <Pressable
                  onPress={() => setShowAllInstances((v) => !v)}
                  style={styles.linkBtn}
                  accessibilityRole="button"
                >
                  <Text style={styles.linkBtnText}>
                    {showAllInstances ? '‹ צמצם' : `הצג את כל ${series.instances.length} המפגשים ›`}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          <Pressable
            onPress={onDelete}
            style={styles.deleteBtn}
            accessibilityRole="button"
            accessibilityLabel="מחק פגישה"
          >
            <Text style={styles.deleteText}>מחק פגישה</Text>
          </Pressable>
        </>
      ) : null}

      <OptionPickerSheet
        visible={picker === 'project'}
        title="פרויקט"
        options={projects.map((p) => ({ id: p.id, label: p.name }))}
        selected={form.projectId ? [form.projectId] : []}
        noneLabel="ללא פרויקט"
        emptyText="לא נמצא פרויקט"
        onChange={(ids) => patchForm({ projectId: ids[0] ?? null })}
        onClose={() => setPicker(null)}
      />
      <OptionPickerSheet
        visible={picker === 'type'}
        title="סוג פגישה"
        options={meetingTypes.map((t) => ({ id: t.id, label: t.name }))}
        selected={form.typeId ? [form.typeId] : []}
        noneLabel="ללא סוג"
        emptyText="לא נמצא סוג פגישה"
        onChange={(ids) => patchForm({ typeId: ids[0] ?? null })}
        onClose={() => setPicker(null)}
      />
      <OptionPickerSheet
        visible={picker === 'people'}
        title="משתתפים"
        options={pickablePeople.map((p) => ({
          id: p.id,
          label: p.name,
          meta: [p.role, p.company].filter(Boolean).join(' · ') || null,
        }))}
        selected={peopleIds}
        multiple
        searchPlaceholder="חפש לפי שם, חברה או תפקיד"
        emptyText="אין אנשי קשר תואמים"
        onChange={(ids) => void onPeopleChange(ids)}
        onClose={() => setPicker(null)}
      />
    </FormSheetScaffold>
  )
}

function Chip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={[styles.chip, active && styles.chipActive]}
    >
      <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
    </Pressable>
  )
}

const TREND_COLOR: Record<string, string> = {
  warming: colors.accent,
  cooling: colors.coral,
  stable: colors.textMuted,
}

/** Read-only "where it stands" card: the score line and each attendee's trend. */
function InsightCard({ insight }: { insight: MobileMeetingInsight }) {
  const peopleRows = insight.people ?? []
  if (!insight.scoreText && !insight.atmosphereText && peopleRows.length === 0) return null
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>איפה זה עומד</Text>
      {insight.atmosphereText ? (
        <Text style={styles.bodyText}>
          <Text style={styles.faintInline}>אווירה: </Text>
          {insight.atmosphereText}
        </Text>
      ) : null}
      {insight.scoreText ? (
        <Text style={styles.bodyText}>
          <Text style={styles.faintInline}>ציון: </Text>
          {insight.scoreText}
        </Text>
      ) : null}
      {peopleRows.map((p) => (
        <View key={p.personId} style={styles.insightPerson}>
          <View style={[styles.trendDot, { backgroundColor: TREND_COLOR[p.trend ?? ''] ?? colors.textFaint }]} />
          <Text style={[styles.bodyText, styles.insightPersonText]}>
            <Text style={styles.insightName}>{p.name}</Text>
            {p.text ? ` — ${p.text}` : ''}
          </Text>
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  label: {
    color: colors.textFaint,
    fontSize: 13,
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 12,
  },
  input: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: colors.text,
    fontSize: 16,
    minHeight: 48,
    writingDirection: 'rtl',
  },
  multiline: { minHeight: 96, textAlignVertical: 'top' },
  fieldBtn: { justifyContent: 'center' },
  fieldText: { color: colors.text, fontSize: 16, textAlign: 'right', writingDirection: 'rtl' },
  fieldPlaceholder: { color: colors.textMuted },
  pickerDone: { alignSelf: 'flex-start', minHeight: 44, paddingHorizontal: 16, justifyContent: 'center' },
  pickerDoneText: { color: colors.accent, fontSize: 15, fontWeight: '600' },
  error: { color: colors.error, textAlign: 'center', writingDirection: 'rtl', paddingVertical: 4 },
  notionHint: { color: colors.info, fontSize: 12, textAlign: 'right', writingDirection: 'rtl', marginTop: 4 },

  badgeRow: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  pill: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.pill,
  },
  pillAccent: { backgroundColor: colors.accent + '22', borderColor: colors.accent + '33' },
  pillText: { color: colors.textMuted, fontSize: 11, fontWeight: '500', writingDirection: 'rtl' },
  metaLine: { color: colors.textFaint, fontSize: 14, textAlign: 'right', writingDirection: 'rtl', marginTop: 4 },
  locationRow: { minHeight: 44, justifyContent: 'center' },
  locationText: { color: colors.info, fontSize: 14, textAlign: 'right', writingDirection: 'rtl' },

  actionRow: { flexDirection: 'row-reverse', gap: 8, marginTop: 4 },
  actionBtn: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.button,
    backgroundColor: colors.surfaceRaised,
    paddingHorizontal: 12,
  },
  actionBtnText: { color: colors.text, fontSize: 15, fontWeight: '600', writingDirection: 'rtl' },
  actionBtnPrimary: { backgroundColor: colors.accent },
  actionBtnPrimaryText: { color: colors.bg, fontSize: 15, fontWeight: '700', writingDirection: 'rtl' },
  secondaryBtn: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.button,
    backgroundColor: colors.surfaceRaised,
  },
  secondaryBtnText: { color: colors.text, fontSize: 15, fontWeight: '600', writingDirection: 'rtl' },

  card: {
    backgroundColor: colors.surfaceCard,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: 8,
    marginTop: 12,
  },
  cardHeader: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardHeaderEnd: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  cardTitle: {
    color: colors.textFaint,
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'right',
    writingDirection: 'rtl',
    flexShrink: 1,
  },
  bodyText: {
    color: colors.textMuted,
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  muted: { color: colors.textMuted, fontSize: 14, textAlign: 'right', writingDirection: 'rtl' },
  faint: { color: colors.textFaint, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
  faintInline: { color: colors.textFaint },
  linkBtn: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'flex-start' },
  linkBtnText: { color: colors.accent, fontSize: 13, fontWeight: '600', writingDirection: 'rtl' },

  chips: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
  },
  chipActive: { backgroundColor: colors.accent + '22', borderColor: colors.accent },
  chipText: { color: colors.textMuted, fontSize: 13, writingDirection: 'rtl' },
  chipTextActive: { color: colors.accent, fontWeight: '600' },

  personRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 4 },
  personMain: { flex: 1, flexDirection: 'row-reverse', alignItems: 'center', gap: 10, minHeight: 48 },
  personTextCol: { flex: 1, minWidth: 0 },
  personName: { color: colors.text, fontSize: 15, fontWeight: '500', textAlign: 'right', writingDirection: 'rtl' },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 13, fontWeight: '700' },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  iconBtnText: { color: colors.textMuted, fontSize: 24, lineHeight: 28 },

  taskRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  checkHit: { width: 44, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colors.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxChecked: { borderColor: colors.accent, backgroundColor: colors.accent },
  checkmark: { color: colors.bg, fontSize: 13, fontWeight: '700', lineHeight: 16 },
  taskMain: { flex: 1, minWidth: 0, minHeight: 48, justifyContent: 'center', paddingVertical: 6 },
  taskTitle: { color: colors.text, fontSize: 15, textAlign: 'right', writingDirection: 'rtl' },
  taskTitleDone: { color: colors.textFaint, textDecorationLine: 'line-through' },
  priorityDot: { width: 8, height: 8, borderRadius: 4 },
  trendDot: { width: 8, height: 8, borderRadius: 4, marginTop: 7 },
  quickRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  quickInput: { flex: 1, fontSize: 15, minHeight: 44, paddingVertical: 8 },
  quickBtn: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: radius.button,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickBtnText: { color: colors.bg, fontSize: 14, fontWeight: '700', writingDirection: 'rtl' },
  disabled: { opacity: 0.5 },

  noteRow: { gap: 4, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },

  instanceRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 8,
    borderRadius: radius.button,
  },
  instanceRowCurrent: { backgroundColor: colors.surfaceHover },
  instanceDate: { color: colors.textFaint, fontSize: 12, width: 78, textAlign: 'right' },
  instanceTitle: { flex: 1, color: colors.textMuted, fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  instanceCurrent: { color: colors.accent, fontSize: 11 },

  insightPerson: { flexDirection: 'row-reverse', alignItems: 'flex-start', gap: 8 },
  insightPersonText: { flex: 1 },
  insightName: { color: colors.text, fontWeight: '600' },

  deleteBtn: {
    marginTop: 32,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.coral + '66',
  },
  deleteText: { color: colors.coral, fontSize: 16, fontWeight: '600', writingDirection: 'rtl' },
})
