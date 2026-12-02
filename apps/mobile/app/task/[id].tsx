import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native'
import { Text, TextInput } from '../../components/Text'
import DateTimePicker, {
  type DateTimePickerEvent,
} from '@react-native-community/datetimepicker'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { KeyboardSafe } from '../../components/KeyboardSafe'
import { OptionPickerSheet } from '../../components/OptionPickerSheet'
import { useAuth } from '../../lib/auth'
import {
  createTask,
  fetchMeetings,
  fetchPeople,
  fetchProjects,
  fetchSelfPerson,
  fetchTask,
  fetchWorkspaces,
  updateTask,
  type MobileMeeting,
  type MobilePerson,
  type MobileProject,
  type MobileWorkspace,
  type TaskInput,
} from '../../lib/data'
import { createTrpcClient } from '../../lib/trpc'
import {
  colors,
  radius,
  PRIORITY_COLOR,
  PRIORITY_LABEL,
  STATUS_COLOR,
  STATUS_LABEL,
  STATUS_ORDER,
} from '../../lib/theme'

const PRIORITIES = ['high', 'medium', 'low'] as const

/** Local-time YYYY-MM-DD — `toISOString()` would shift the day across timezones. */
function toDateInput(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function parseDateInput(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const [, year, month, day] = match
  const date = new Date(Number(year), Number(month) - 1, Number(day))
  return Number.isNaN(date.getTime()) ? null : date
}

function formatDateLabel(value: string): string {
  const date = parseDateInput(value)
  if (!date) return value
  return date.toLocaleDateString('he-IL', {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

export default function TaskDetailScreen() {
  const { 
    id, 
    title: titleParam, 
    priority: priorityParam, 
    dueDate: dueDateParam, 
    assigneeId: assigneeIdParam, 
    meetingId: meetingIdParam, 
    projectId: projectIdParam, 
    workspaceId: workspaceIdParam 
  } = useLocalSearchParams<{ 
    id: string 
    title?: string
    priority?: string
    dueDate?: string
    assigneeId?: string
    meetingId?: string
    projectId?: string
    workspaceId?: string
  }>()
  const isNew = !id || id === 'new'
  const { token } = useAuth()
  const router = useRouter()
  const scrollRef = useRef<ScrollView>(null)

  const [loading, setLoading] = useState(!isNew)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notionHint, setNotionHint] = useState(false)
  const [workspaces, setWorkspaces] = useState<MobileWorkspace[]>([])

  const [title, setTitle] = useState('')
  const [status, setStatus] = useState<string>('not_started')
  const [priority, setPriority] = useState<'high' | 'medium' | 'low'>('medium')
  const [dueDate, setDueDate] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [workspaceId, setWorkspaceId] = useState<string | null>(null)
  const [people, setPeople] = useState<MobilePerson[]>([])
  const [selfPersonId, setSelfPersonId] = useState<string | null>(null)
  const [assigneeId, setAssigneeId] = useState<string | null>(null)
  const [assigneePickerOpen, setAssigneePickerOpen] = useState(false)
  const [assigneeSearch, setAssigneeSearch] = useState('')
  const [meetingId, setMeetingId] = useState<string | null>(null)
  const [projectId, setProjectId] = useState<string | null>(null)
  const [projects, setProjects] = useState<MobileProject[]>([])
  const [meetings, setMeetings] = useState<MobileMeeting[]>([])
  const [relatedIds, setRelatedIds] = useState<string[]>([])
  /** Related people as loaded; `null` until known, so a failed load never wipes them on save. */
  /** An existing task's fields arrived. Saving an unloaded form would overwrite the real task. */
  const [taskLoaded, setTaskLoaded] = useState(false)
  const [loadedRelatedIds, setLoadedRelatedIds] = useState<string[] | null>(isNew ? [] : null)
  const [openPicker, setOpenPicker] = useState<'project' | 'meeting' | 'related' | null>(null)

  const selectedWorkspace = workspaces.find((w) => w.id === workspaceId)
  const willCreateInNotion = isNew && (selectedWorkspace?.notionDatabases?.length ?? 0) > 0
  const assignee = people.find((p) => p.id === assigneeId) ?? null
  const project = projects.find((p) => p.id === projectId) ?? null
  const meeting = meetings.find((m) => m.id === meetingId) ?? null
  const projectOptions = useMemo(
    () => projects.map((p) => ({ id: p.id, label: p.name })),
    [projects],
  )
  // Newest first, like the web's "פגישה קשורה" select.
  const meetingOptions = useMemo(
    () =>
      [...meetings]
        .filter((m) => m.date && !m.date.startsWith('9999'))
        .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
        .map((m) => ({ id: m.id, label: m.title, meta: formatDateLabel(m.date.slice(0, 10)) })),
    [meetings],
  )
  const relatedOptions = useMemo(
    () =>
      people
        .filter((p) => p.id !== selfPersonId)
        .map((p) => ({ id: p.id, label: p.name, meta: p.company })),
    [people, selfPersonId],
  )
  const relatedNames = relatedIds
    .map((pid) => people.find((p) => p.id === pid)?.name)
    .filter((name): name is string => Boolean(name))

  const load = useCallback(async () => {
    if (!token) return
    try {
      const [ws, contacts, self] = await Promise.all([
        fetchWorkspaces(token),
        fetchPeople(token),
        fetchSelfPerson(token),
      ])
      setWorkspaces(ws)
      // The owner may not be in `people.list` yet on a fresh install.
      setPeople(contacts.some((p) => p.id === self.id) ? contacts : [self, ...contacts])
      setSelfPersonId(self.id)
      // Pickers are optional context: a failure here must not block the form.
      void fetchProjects(token).then(setProjects).catch(() => {})
      void fetchMeetings(token).then(setMeetings).catch(() => {})
      if (isNew) {
        // Apply pre-fill from query params
        if (titleParam) setTitle(titleParam)
        if (priorityParam && ['high', 'medium', 'low'].includes(priorityParam)) {
          setPriority(priorityParam as 'high' | 'medium' | 'low')
        }
        // New tasks default to today, like the web form.
        setDueDate(dueDateParam || toDateInput(new Date()))
        if (assigneeIdParam) setAssigneeId(assigneeIdParam)
        else setAssigneeId(self.id) // Default to self if no assignee specified
        if (meetingIdParam) setMeetingId(meetingIdParam)
        if (projectIdParam) setProjectId(projectIdParam)
        if (workspaceIdParam) setWorkspaceId(workspaceIdParam)
      } else if (id) {
        setLoading(true)
        const task = await fetchTask(token, id)
        if (!task) {
          setError('המשימה לא נמצאה')
          return
        }
        setTitle(task.title)
        setTaskLoaded(true)
        setStatus(task.status ?? (task.done ? 'done' : 'not_started'))
        setPriority(task.priority)
        setDueDate(task.dueDate ? task.dueDate.slice(0, 10) : '')
        setWorkspaceId(task.workspaceId ?? null)
        setAssigneeId(task.assigneeId ?? null)
        // Keep the task's links: the save payload sends both, and the server
        // clears whatever arrives as null.
        setMeetingId(task.meetingId ?? null)
        setProjectId(task.projectId ?? null)
        try {
          const ids = (await createTrpcClient(token).tasks.getTaskPeople.query({ id })) as string[]
          setRelatedIds(ids)
          setLoadedRelatedIds(ids)
        } catch {
          setLoadedRelatedIds(null)
        }
        setNotionHint(task.source === 'notion' && Boolean(task.notionPageId))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'טעינה נכשלה')
    } finally {
      setLoading(false)
    }
  }, [token, id, isNew, titleParam, priorityParam, dueDateParam, assigneeIdParam, meetingIdParam, projectIdParam, workspaceIdParam])

  const visiblePeople = useMemo(() => {
    const ordered = selfPersonId
      ? [
          ...people.filter((p) => p.id === selfPersonId),
          ...people.filter((p) => p.id !== selfPersonId),
        ]
      : people
    const q = assigneeSearch.trim().toLowerCase()
    if (!q) return ordered
    return ordered.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.id === selfPersonId && 'אני'.includes(q)) ||
        (p.company ?? '').toLowerCase().includes(q) ||
        (p.role ?? '').toLowerCase().includes(q),
    )
  }, [people, selfPersonId, assigneeSearch])

  const closeAssigneePicker = () => {
    setAssigneePickerOpen(false)
    setAssigneeSearch('')
  }

  const pickAssignee = (personId: string | null) => {
    setAssigneeId(personId)
    closeAssigneePicker()
  }

  useEffect(() => {
    void load()
  }, [load])

  const onPickDate = (event: DateTimePickerEvent, picked?: Date) => {
    // Android owns its own dialog and fires once; iOS keeps the inline picker
    // mounted until the user dismisses it explicitly.
    if (Platform.OS !== 'ios') setPickerOpen(false)
    if (event.type === 'dismissed' || !picked) return
    setDueDate(toDateInput(picked))
  }

  const onSave = async () => {
    if (!token || (!isNew && !taskLoaded)) return
    const trimmed = title.trim()
    if (!trimmed) {
      setError('צריך כותרת למשימה')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const payload: TaskInput = {
        title: trimmed,
        status,
        priority,
        dueDate: dueDate.trim() || null,
        workspaceId,
        meetingId,
        projectId,
      }
      // Only send an assignee once the picker actually has state. If loading the
      // owner failed, omitting the key lets the server apply its own default
      // rather than silently creating an unassigned task.
      if (assigneeId !== null || selfPersonId !== null) payload.assigneeId = assigneeId
      const saveRelated = async (taskId: string | undefined) => {
        if (!taskId || loadedRelatedIds === null) return
        const before = [...loadedRelatedIds].sort().join(',')
        const after = [...relatedIds].sort().join(',')
        if (before === after) return
        await createTrpcClient(token).tasks.setTaskPeople.mutate({ taskId, personIds: relatedIds })
      }
      if (isNew) {
        const result = await createTask(token, payload)
        await saveRelated((result as { id?: string }).id)
        if (result.notionSync && !result.notionSync.ok) {
          setError('המשימה נשמרה, אבל לא נוצרה ב-Notion')
          setSaving(false)
          // Still dismiss after a beat so the user sees the message, then leave.
          setTimeout(() => router.back(), 1200)
          return
        }
      } else if (id) {
        const result = await updateTask(token, id, payload)
        await saveRelated(id)
        if (result.notionSync && !result.notionSync.ok) {
          setError('נשמר מקומית, אבל העדכון ל-Notion נכשל')
          setSaving(false)
          // Still dismiss after a beat so the user sees the message, then leave.
          setTimeout(() => router.back(), 1200)
          return
        }
      }
      router.back()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שמירה נכשלה')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    )
  }

  if (!isNew && !taskLoaded) {
    return (
      <View style={styles.center}>
        <Text style={styles.error}>{error ?? 'טעינה נכשלה'}</Text>
        <Pressable
          onPress={() => void load()}
          style={styles.retryBtn}
          accessibilityRole="button"
          accessibilityLabel="נסה שוב"
        >
          <Text style={styles.headerAction}>נסה שוב</Text>
        </Pressable>
      </View>
    )
  }

  return (
    <>
      <Stack.Screen
        options={{
          title: isNew ? 'משימה חדשה' : 'פרטי משימה',
          headerRight: () => (
            <Pressable
              onPress={() => void onSave()}
              disabled={saving || !title.trim()}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="שמור"
            >
              <Text
                style={[
                  styles.headerAction,
                  (saving || !title.trim()) && styles.headerActionDisabled,
                ]}
              >
                {saving ? 'שומר…' : 'שמור'}
              </Text>
            </Pressable>
          ),
          headerLeft: () => (
            <Pressable
              onPress={() => router.back()}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="ביטול"
            >
              <Text style={styles.headerAction}>ביטול</Text>
            </Pressable>
          ),
        }}
      />

      <KeyboardSafe style={styles.flex} scrollRef={scrollRef}>
        <ScrollView
          ref={scrollRef}
          style={styles.flex}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
        >
          {notionHint ? (
            <View style={styles.hint}>
              <Text style={styles.hintText}>
                מסונכרן עם Notion — שינוי סטטוס יעודכן גם שם
              </Text>
            </View>
          ) : null}

          {error ? <Text style={styles.error}>{error}</Text> : null}

          <Text style={styles.label}>כותרת</Text>
          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder="מה צריך לעשות?"
            placeholderTextColor={colors.textMuted}
            style={[styles.input, styles.inputRtl, styles.titleInput]}
            autoFocus={isNew}
            textAlign="right"
            textAlignVertical="top"
            multiline
            scrollEnabled={false}
            accessibilityLabel="כותרת המשימה"
          />

          <Text style={styles.label}>אחראי</Text>
          <Pressable
            onPress={() => setAssigneePickerOpen(true)}
            style={[styles.input, styles.assigneeField]}
            accessibilityRole="button"
            accessibilityLabel={
              assignee ? `אחראי ${assignee.id === selfPersonId ? 'אני' : assignee.name}` : 'בחר אחראי'
            }
          >
            <Text style={[styles.dateText, !assignee && styles.datePlaceholder]}>
              {assignee ? (assignee.id === selfPersonId ? 'אני' : assignee.name) : 'ללא אחראי'}
            </Text>
          </Pressable>

          <Text style={styles.label}>אנשים קשורים</Text>
          <Pressable
            onPress={() => setOpenPicker('related')}
            style={[styles.input, styles.assigneeField]}
            disabled={loadedRelatedIds === null}
            accessibilityRole="button"
            accessibilityLabel="בחר אנשים קשורים"
          >
            <Text
              style={[styles.dateText, relatedNames.length === 0 && styles.datePlaceholder]}
              numberOfLines={2}
            >
              {relatedNames.length > 0 ? relatedNames.join(', ') : 'ללא'}
            </Text>
          </Pressable>

          <Text style={styles.label}>סטטוס</Text>
          <View style={styles.chips}>
            {STATUS_ORDER.map((key) => {
              const active = status === key
              const color = STATUS_COLOR[key]
              return (
                <Pressable
                  key={key}
                  onPress={() => setStatus(key)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={[
                    styles.chip,
                    active && {
                      borderColor: color,
                      backgroundColor: color + '22',
                    },
                  ]}
                >
                  <Text
                    style={[styles.chipText, active && { color, fontWeight: '600' }]}
                  >
                    {STATUS_LABEL[key]}
                  </Text>
                </Pressable>
              )
            })}
          </View>

          <Text style={styles.label}>עדיפות</Text>
          <View style={styles.chips}>
            {PRIORITIES.map((key) => {
              const active = priority === key
              const color = PRIORITY_COLOR[key]
              return (
                <Pressable
                  key={key}
                  onPress={() => setPriority(key)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={[
                    styles.chip,
                    active && {
                      borderColor: color,
                      backgroundColor: color + '22',
                    },
                  ]}
                >
                  <Text
                    style={[styles.chipText, active && { color, fontWeight: '600' }]}
                  >
                    {PRIORITY_LABEL[key]}
                  </Text>
                </Pressable>
              )
            })}
          </View>

          <Text style={styles.label}>תאריך יעד</Text>
          <View style={styles.dateRow}>
            <Pressable
              onPress={() => setPickerOpen(true)}
              style={[styles.input, styles.dateField]}
              accessibilityRole="button"
              accessibilityLabel={
                dueDate ? `תאריך יעד ${formatDateLabel(dueDate)}` : 'בחר תאריך יעד'
              }
            >
              <Text style={[styles.dateText, !dueDate && styles.datePlaceholder]}>
                {dueDate ? formatDateLabel(dueDate) : 'בחר תאריך'}
              </Text>
            </Pressable>
            {dueDate ? (
              <Pressable
                onPress={() => setDueDate('')}
                style={styles.clearDate}
                accessibilityRole="button"
                accessibilityLabel="נקה תאריך"
              >
                <Text style={styles.clearDateText}>נקה תאריך</Text>
              </Pressable>
            ) : null}
          </View>

          {pickerOpen ? (
            <DateTimePicker
              value={parseDateInput(dueDate) ?? new Date()}
              mode="date"
              display={Platform.OS === 'ios' ? 'inline' : 'default'}
              onChange={onPickDate}
              themeVariant="dark"
            />
          ) : null}

          {pickerOpen && Platform.OS === 'ios' ? (
            <Pressable
              onPress={() => setPickerOpen(false)}
              style={styles.pickerDone}
              accessibilityRole="button"
              accessibilityLabel="סיים בחירת תאריך"
            >
              <Text style={styles.pickerDoneText}>סיום</Text>
            </Pressable>
          ) : null}

          <Text style={styles.label}>פרויקט</Text>
          <Pressable
            onPress={() => setOpenPicker('project')}
            style={[styles.input, styles.assigneeField]}
            accessibilityRole="button"
            accessibilityLabel={project ? `פרויקט ${project.name}` : 'בחר פרויקט'}
          >
            <Text style={[styles.dateText, !project && styles.datePlaceholder]} numberOfLines={1}>
              {project ? project.name : projectId ? 'פרויקט מקושר' : 'ללא פרויקט'}
            </Text>
          </Pressable>

          <Text style={styles.label}>פגישה קשורה</Text>
          <Pressable
            onPress={() => setOpenPicker('meeting')}
            style={[styles.input, styles.assigneeField]}
            accessibilityRole="button"
            accessibilityLabel={meeting ? `פגישה ${meeting.title}` : 'בחר פגישה'}
          >
            <Text style={[styles.dateText, !meeting && styles.datePlaceholder]} numberOfLines={1}>
              {meeting ? meeting.title : meetingId ? 'פגישה מקושרת' : 'ללא פגישה'}
            </Text>
          </Pressable>

          {workspaces.length > 0 ? (
            <>
              <Text style={styles.label}>עולם</Text>
              <View style={styles.chips}>
                <Pressable
                  onPress={() => setWorkspaceId(null)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: workspaceId === null }}
                  style={[styles.chip, workspaceId === null && styles.chipActive]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      workspaceId === null && styles.chipTextActive,
                    ]}
                  >
                    ללא
                  </Text>
                </Pressable>
                {workspaces.map((w) => {
                  const active = workspaceId === w.id
                  return (
                    <Pressable
                      key={w.id}
                      onPress={() => setWorkspaceId(w.id)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      style={[styles.chip, active && styles.chipActive]}
                    >
                      <Text style={[styles.chipText, active && styles.chipTextActive]}>
                        {w.name}
                      </Text>
                    </Pressable>
                  )
                })}
              </View>
              {willCreateInNotion ? (
                <View style={styles.hint}>
                  <Text style={styles.hintText}>
                    המשימה תיווצר גם ב-Notion ({selectedWorkspace?.name})
                  </Text>
                </View>
              ) : null}
            </>
          ) : null}

          <Pressable
            style={[styles.saveBtn, (saving || !title.trim()) && styles.saveBtnDisabled]}
            onPress={() => void onSave()}
            disabled={saving || !title.trim()}
            accessibilityRole="button"
            accessibilityLabel="שמור משימה"
          >
            <Text style={styles.saveBtnText}>{saving ? 'שומר…' : 'שמור'}</Text>
          </Pressable>
        </ScrollView>
      </KeyboardSafe>

      <OptionPickerSheet
        visible={openPicker === 'project'}
        title="פרויקט"
        options={projectOptions}
        selected={projectId ? [projectId] : []}
        noneLabel="ללא פרויקט"
        searchPlaceholder="חיפוש פרויקט…"
        onChange={(ids) => setProjectId(ids[0] ?? null)}
        onClose={() => setOpenPicker(null)}
      />
      <OptionPickerSheet
        visible={openPicker === 'meeting'}
        title="פגישה קשורה"
        options={meetingOptions}
        selected={meetingId ? [meetingId] : []}
        noneLabel="ללא פגישה"
        searchPlaceholder="חיפוש פגישה…"
        onChange={(ids) => setMeetingId(ids[0] ?? null)}
        onClose={() => setOpenPicker(null)}
      />
      <OptionPickerSheet
        visible={openPicker === 'related'}
        title="אנשים קשורים"
        options={relatedOptions}
        selected={relatedIds}
        multiple
        searchPlaceholder="חיפוש איש קשר…"
        emptyText="לא נמצא איש קשר"
        onChange={setRelatedIds}
        onClose={() => setOpenPicker(null)}
      />

      <Modal
        visible={assigneePickerOpen}
        animationType="slide"
        transparent
        onRequestClose={closeAssigneePicker}
      >
        <KeyboardSafe style={styles.modalFill}>
        <Pressable style={styles.modalOverlay} onPress={closeAssigneePicker}>
          <Pressable style={styles.modalCard} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.modalTitle}>אחראי</Text>
            <TextInput
              value={assigneeSearch}
              onChangeText={setAssigneeSearch}
              placeholder="התחל להקליד שם..."
              placeholderTextColor={colors.textMuted}
              style={[styles.input, styles.inputRtl]}
              textAlign="right"
              autoFocus
              accessibilityLabel="חיפוש אחראי"
            />
            <Pressable
              onPress={() => pickAssignee(null)}
              style={styles.personRow}
              accessibilityRole="button"
              accessibilityState={{ selected: assigneeId === null }}
            >
              <Text style={[styles.personName, styles.personNameMuted]}>ללא אחראי</Text>
            </Pressable>
            <FlatList
              data={visiblePeople}
              keyExtractor={(p) => p.id}
              keyboardShouldPersistTaps="handled"
              style={styles.personList}
              ListEmptyComponent={<Text style={styles.emptyText}>לא נמצא איש קשר</Text>}
              renderItem={({ item }) => {
                const active = item.id === assigneeId
                return (
                  <Pressable
                    onPress={() => pickAssignee(item.id)}
                    style={styles.personRow}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <Text
                      style={[styles.personName, active && styles.personNameActive]}
                      numberOfLines={1}
                    >
                      {item.id === selfPersonId ? 'אני' : item.name}
                    </Text>
                    {item.company ? (
                      <Text style={styles.personMeta} numberOfLines={1}>
                        {item.company}
                      </Text>
                    ) : null}
                  </Pressable>
                )
              }}
            />
            <Pressable
              onPress={closeAssigneePicker}
              style={styles.modalClose}
              accessibilityRole="button"
              accessibilityLabel="סגור בחירת אחראי"
            >
              <Text style={styles.modalCloseText}>סגור</Text>
            </Pressable>
          </Pressable>
        </Pressable>
        </KeyboardSafe>
      </Modal>
    </>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  content: { padding: 20, gap: 8, paddingBottom: 40 },
  headerAction: { color: colors.accent, fontSize: 16, fontWeight: '600', paddingHorizontal: 8 },
  headerActionDisabled: { color: colors.textMuted },
  label: {
    color: colors.textFaint,
    fontSize: 12,
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 12,
  },
  input: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    paddingHorizontal: 12,
    paddingVertical: 11,
    color: colors.text,
    fontSize: 16,
    minHeight: 48,
  },
  inputRtl: { writingDirection: 'rtl' },
  titleInput: {
    minHeight: 72,
    paddingTop: 12,
    paddingBottom: 12,
  },
  dateRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  dateField: { flex: 1, justifyContent: 'center' },
  assigneeField: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
  },
  modalFill: { flex: 1 },
  modalOverlay: {
    flex: 1,
    backgroundColor: '#00000099',
    justifyContent: 'flex-end',
  },
  modalCard: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    padding: 20,
    paddingBottom: 32,
    gap: 10,
    maxHeight: '80%',
  },
  modalTitle: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  personList: { flexGrow: 0 },
  personRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  personName: {
    color: colors.text,
    fontSize: 15,
    textAlign: 'right',
    writingDirection: 'rtl',
    flexShrink: 1,
  },
  personNameActive: { color: colors.accent, fontWeight: '600' },
  personNameMuted: { color: colors.textMuted },
  personMeta: { color: colors.textMuted, fontSize: 12, writingDirection: 'rtl', flexShrink: 1 },
  emptyText: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'right',
    writingDirection: 'rtl',
    paddingVertical: 12,
  },
  modalClose: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalCloseText: { color: colors.accent, fontSize: 16, fontWeight: '600' },
  dateText: { color: colors.text, fontSize: 16, textAlign: 'right', writingDirection: 'rtl' },
  datePlaceholder: { color: colors.textMuted },
  clearDate: {
    minHeight: 48,
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
  clearDateText: { color: colors.textMuted, fontSize: 13, writingDirection: 'rtl' },
  pickerDone: {
    alignSelf: 'flex-start',
    minHeight: 44,
    paddingHorizontal: 16,
    justifyContent: 'center',
  },
  pickerDoneText: { color: colors.accent, fontSize: 15, fontWeight: '600' },
  chips: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    minHeight: 40,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
  },
  chipActive: {
    backgroundColor: colors.accent + '22',
    borderColor: colors.accent,
  },
  chipText: { color: colors.textMuted, fontSize: 13, writingDirection: 'rtl' },
  chipTextActive: { color: colors.accent, fontWeight: '600' },
  hint: {
    backgroundColor: colors.info + '22',
    borderColor: colors.info + '66',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginBottom: 4,
  },
  hintText: {
    color: colors.info,
    fontSize: 13,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  error: {
    color: colors.error,
    textAlign: 'center',
    writingDirection: 'rtl',
    paddingVertical: 4,
  },
  saveBtn: {
    marginTop: 24,
    backgroundColor: colors.accent,
    borderRadius: radius.button,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnDisabled: { opacity: 0.45 },
  retryBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 16 },
  saveBtnText: { color: colors.bg, fontSize: 15, fontWeight: '600' },
})
