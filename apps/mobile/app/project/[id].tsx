import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  StyleSheet,
  View,
} from 'react-native'
import { Text, TextInput } from '../../components/Text'
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router'
import { ColorSwatches } from '../../components/ColorSwatches'
import { EntityPicker } from '../../components/EntityPicker'
import { FormSheetScaffold } from '../../components/FormSheetScaffold'
import { ProjectVibeCard } from '../../components/ProjectVibeCard'
import { MeetingNotesList, RelatedMeetingRows } from '../../components/RelatedLists'
import { useAuth } from '../../lib/auth'
import {
  deleteProject,
  fetchPeople,
  toggleTaskDone,
  writeProjectStanding,
  type MobilePerson,
  type MobileProjectStanding,
  type MobileTask,
} from '../../lib/data'
import {
  addProjectPerson,
  fetchProjectFull,
  fetchProjectRelatedFull,
  fetchWorkspaceTree,
  removeProjectPerson,
  updateProjectFull,
  type MobileProjectFull,
  type MobileProjectRelatedFull,
} from '../../lib/data-people'
import {
  DEFAULT_PROJECT_COLOR,
  PROJECT_COLORS,
  flattenWorlds,
  notionPageUrl,
  orderMeetingsUpcomingThenPast,
  shortDateLabel,
  type WorldNode,
} from '../../lib/people-helpers'
import { groupTasksByDueState, sortTasksByPriorityThenDue } from '../../lib/sort-tasks'
import { todayKey } from '../../lib/task-due'
import { colors, PRIORITY_COLOR, radius } from '../../lib/theme'

const WORLD_SOURCE_LABEL: Record<string, string> = {
  manual: 'ידני',
  tasks: 'לפי משימות',
  meetings: 'לפי פגישות',
}

/** Past meetings shown before "הצג הכול". */
const PAST_PREVIEW = 5

export default function ProjectDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { token } = useAuth()
  const router = useRouter()

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [project, setProject] = useState<MobileProjectFull | null>(null)

  const [name, setName] = useState('')
  const [color, setColor] = useState<string>(DEFAULT_PROJECT_COLOR)
  /** '' = no world. */
  const [workspaceId, setWorkspaceId] = useState('')
  const [worlds, setWorlds] = useState<WorldNode[]>([])
  const [related, setRelated] = useState<MobileProjectRelatedFull | null>(null)
  const [standing, setStanding] = useState<MobileProjectStanding | null>(null)
  const [writingBrief, setWritingBrief] = useState(false)
  const [briefError, setBriefError] = useState<string | null>(null)
  const [peoplePickerOpen, setPeoplePickerOpen] = useState(false)
  const [allPeople, setAllPeople] = useState<MobilePerson[] | null>(null)
  const [rosterBusy, setRosterBusy] = useState(false)
  const [notesOpen, setNotesOpen] = useState(false)
  const [showAllPast, setShowAllPast] = useState(false)
  const hasLoadedOnce = useRef(false)

  /** Roster, meetings, tasks, summaries. Safe to re-run; never touches the form fields. */
  const loadRelated = useCallback(async () => {
    if (!token || !id) return
    const next = await fetchProjectRelatedFull(token, id).catch(() => null)
    if (!next) return
    setRelated(next)
    setStanding(next.standing)
  }, [token, id])

  useEffect(() => {
    if (!token || !id) return
    let cancelled = false
    void (async () => {
      setLoading(true)
      setError(null)
      try {
        const [row, tree] = await Promise.all([
          fetchProjectFull(token, id),
          fetchWorkspaceTree(token).catch(() => [] as WorldNode[]),
          loadRelated(),
        ])
        if (cancelled) return
        if (!row) {
          setError('הפרויקט לא נמצא')
          return
        }
        setProject(row)
        setName(row.name)
        setColor(row.color ?? DEFAULT_PROJECT_COLOR)
        setWorkspaceId(row.workspaceId ?? '')
        setWorlds(tree)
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
  }, [token, id, loadRelated])

  // Coming back from a new or edited task, a meeting or a contact: refresh the lists, keep the form.
  useFocusEffect(
    useCallback(() => {
      if (!hasLoadedOnce.current) return
      void loadRelated()
    }, [loadRelated]),
  )

  const tasks = related?.tasks ?? []
  const roster = related?.people ?? []
  const meetingNotes = related?.meetingNotes ?? []

  const taskGroups = useMemo(
    () => groupTasksByDueState(sortTasksByPriorityThenDue(tasks)),
    [tasks],
  )
  const openCount = useMemo(
    () => taskGroups.filter((group) => group.key === 'overdue' || group.key === 'upcoming').reduce((sum, group) => sum + group.tasks.length, 0),
    [taskGroups],
  )
  const meetings = useMemo(
    () => orderMeetingsUpcomingThenPast(related?.meetings ?? [], todayKey()),
    [related?.meetings],
  )
  const worldOptions = useMemo(() => flattenWorlds(worlds), [worlds])

  const onWriteBrief = async () => {
    if (!token || !id || writingBrief) return
    setWritingBrief(true)
    setBriefError(null)
    try {
      const next = await writeProjectStanding(token, id)
      setStanding(next)
    } catch (err) {
      setBriefError(err instanceof Error ? err.message : 'כתיבת התמצית נכשלה. אפשר לנסות שוב.')
    } finally {
      setWritingBrief(false)
    }
  }

  const onSave = async () => {
    if (!token || !id || !project || saving) return
    const trimmed = name.trim()
    if (!trimmed) {
      setError('צריך שם לפרויקט')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const worldChanged = workspaceId !== (project.workspaceId ?? '')
      await updateProjectFull(token, {
        id,
        name: trimmed,
        color,
        // Sent only on a real change: the server re-resolves every linked meeting's world when it is present.
        ...(worldChanged ? { workspaceId: workspaceId || null } : {}),
      })
      router.back()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שמירה נכשלה')
    } finally {
      setSaving(false)
    }
  }

  const onDelete = () => {
    Alert.alert('מחיקת פרויקט', 'למחוק את הפרויקט?', [
      { text: 'ביטול', style: 'cancel' },
      {
        text: 'מחק',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            if (!token || !id) return
            try {
              await deleteProject(token, id)
              router.back()
            } catch {
              setError('מחיקה נכשלה')
            }
          })()
        },
      },
    ])
  }

  const setTasks = (update: (list: MobileTask[]) => MobileTask[]) =>
    setRelated((r) => (r ? { ...r, tasks: update(r.tasks) } : r))

  const onToggleTask = async (taskId: string) => {
    if (!token) return
    const prev = tasks.find((t) => t.id === taskId)
    if (!prev) return
    setTasks((list) =>
      list.map((t) =>
        t.id === taskId ? { ...t, done: !t.done, status: !t.done ? 'done' : 'not_started' } : t,
      ),
    )
    try {
      const result = await toggleTaskDone(token, taskId)
      setTasks((list) =>
        list.map((t) =>
          t.id === taskId
            ? { ...t, done: result.done, status: result.status ?? t.status }
            : t,
        ),
      )
    } catch {
      setTasks((list) => list.map((t) => (t.id === taskId ? prev : t)))
    }
  }

  const togglePeoplePicker = () => {
    const next = !peoplePickerOpen
    setPeoplePickerOpen(next)
    if (next && !allPeople && token) {
      void fetchPeople(token)
        .then(setAllPeople)
        .catch(() => setAllPeople([]))
    }
  }

  const onAddPerson = async (personId: string) => {
    if (!token || !id || rosterBusy) return
    setRosterBusy(true)
    try {
      await addProjectPerson(token, id, personId)
      await loadRelated()
    } catch {
      Alert.alert('שגיאה', 'הוספת האדם נכשלה')
    } finally {
      setRosterBusy(false)
    }
  }

  const onRemovePerson = (personId: string, personName: string) => {
    Alert.alert('הסרה מהפרויקט', `להסיר את ${personName} מהפרויקט?`, [
      { text: 'ביטול', style: 'cancel' },
      {
        text: 'הסר',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            if (!token || !id || rosterBusy) return
            setRosterBusy(true)
            try {
              await removeProjectPerson(token, id, personId)
              await loadRelated()
            } catch {
              Alert.alert('שגיאה', 'ההסרה נכשלה')
            } finally {
              setRosterBusy(false)
            }
          })()
        },
      },
    ])
  }

  const openMeeting = (meetingId: string) => router.push(`/meeting/${meetingId}` as Href)

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    )
  }

  if (!project) {
    return (
      <FormSheetScaffold title="פרטי פרויקט">
        <Text style={styles.error}>{error ?? 'הפרויקט לא נמצא'}</Text>
      </FormSheetScaffold>
    )
  }

  const notionPageId = project.notionPageId
  const sourceLabel = project.workspaceSource ? WORLD_SOURCE_LABEL[project.workspaceSource] : null
  const pastShown = showAllPast ? meetings.past : meetings.past.slice(0, PAST_PREVIEW)
  const meetingCount = meetings.upcoming.length + meetings.past.length

  return (
    <FormSheetScaffold
      title="פרטי פרויקט"
      onSave={() => void onSave()}
      saving={saving}
      saveDisabled={!name.trim()}
    >
      {error ? <Text style={styles.error}>{error}</Text> : null}

      {project.companyName || notionPageId ? (
        <View style={styles.metaRow}>
          {project.companyName ? <Text style={styles.metaText}>{project.companyName}</Text> : null}
          {notionPageId ? (
            <Pressable
              onPress={() =>
                void Linking.openURL(notionPageUrl(notionPageId)).catch(() =>
                  Alert.alert('שגיאה', 'לא ניתן לפתוח את Notion'),
                )
              }
              style={styles.linkHit}
              accessibilityRole="link"
            >
              <Text style={styles.link}>פתח ב-Notion ↗</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <ProjectVibeCard
        warmth={related?.warmth ?? null}
        standing={standing}
        writing={writingBrief}
        writeError={briefError}
        onWrite={() => void onWriteBrief()}
        onOpenMeeting={openMeeting}
      />

      <Text style={styles.label}>שם הפרויקט</Text>
      <TextInput
        value={name}
        onChangeText={setName}
        placeholder="שם"
        placeholderTextColor={colors.textMuted}
        style={styles.input}
        textAlign="right"
      />

      <Text style={styles.label}>צבע</Text>
      <ColorSwatches colors={PROJECT_COLORS} value={color} onChange={setColor} />

      <View style={styles.labelRow}>
        <Text style={styles.label}>עולם</Text>
        {sourceLabel ? <Text style={styles.sourceText}>{sourceLabel}</Text> : null}
      </View>
      <View style={styles.chips}>
        <Pressable
          onPress={() => setWorkspaceId('')}
          style={[styles.chip, !workspaceId && styles.chipActive]}
          accessibilityRole="button"
          accessibilityState={{ selected: !workspaceId }}
        >
          <Text style={[styles.chipText, !workspaceId && styles.chipTextActive]}>ללא עולם</Text>
        </Pressable>
        {worldOptions.map((world) => {
          const active = workspaceId === world.id
          return (
            <Pressable
              key={world.id}
              onPress={() => setWorkspaceId(world.id)}
              style={[styles.chip, active && styles.chipActive]}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>{world.label}</Text>
            </Pressable>
          )
        })}
      </View>

      <View style={styles.blockHeader}>
        <Text style={styles.sectionTitle}>אנשים ({roster.length})</Text>
        <Pressable
          onPress={togglePeoplePicker}
          style={styles.linkHit}
          accessibilityRole="button"
          accessibilityState={{ expanded: peoplePickerOpen }}
        >
          <Text style={styles.link}>{peoplePickerOpen ? 'סגור' : '+ הוסף אדם'}</Text>
        </Pressable>
      </View>
      {peoplePickerOpen ? (
        <EntityPicker
          options={(allPeople ?? [])
            .filter((p) => !roster.some((r) => r.id === p.id))
            .map((p) => ({ id: p.id, name: p.name, subtitle: p.company ?? p.role, color: p.color }))}
          placeholder="חיפוש לפי שם..."
          emptyLabel="לא נמצא איש קשר"
          loading={allPeople === null}
          disabled={rosterBusy}
          onPick={(personId) => void onAddPerson(personId)}
        />
      ) : null}
      {roster.length === 0 ? (
        <Text style={styles.empty}>אין אנשים משויכים</Text>
      ) : (
        <View style={styles.roster}>
          {roster.map((p) => (
            <View key={p.id} style={styles.rosterPill}>
              <Pressable
                onPress={() => router.push(`/person/${p.id}` as Href)}
                style={styles.rosterLink}
                accessibilityRole="link"
                accessibilityLabel={`הצג פרטי איש קשר ${p.name}`}
              >
                <View style={[styles.rosterDot, { backgroundColor: p.color ?? colors.accent }]} />
                <Text style={styles.rosterName} numberOfLines={1}>{p.name}</Text>
              </Pressable>
              <Pressable
                onPress={() => onRemovePerson(p.id, p.name)}
                disabled={rosterBusy}
                style={styles.rosterRemove}
                accessibilityRole="button"
                accessibilityLabel={`הסר את ${p.name} מהפרויקט`}
              >
                <Text style={styles.rosterRemoveText}>✕</Text>
              </Pressable>
            </View>
          ))}
        </View>
      )}

      <View style={styles.blockHeader}>
        <Text style={styles.sectionTitle}>משימות ({openCount} פתוחות)</Text>
        <Pressable
          onPress={() => router.push(`/task/new?projectId=${encodeURIComponent(id)}` as Href)}
          style={styles.linkHit}
          accessibilityRole="button"
        >
          <Text style={styles.link}>+ משימה</Text>
        </Pressable>
      </View>
      {tasks.length === 0 ? (
        <Text style={styles.empty}>אין משימות בפרויקט</Text>
      ) : (
        taskGroups.map((group) => (
          <View key={group.key}>
            <Text style={styles.groupLabel}>{group.label}</Text>
            {group.tasks.map((task) => (
              <View key={task.id} style={styles.taskRow}>
                <Pressable
                  onPress={() => void onToggleTask(task.id)}
                  style={styles.checkHit}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: task.done }}
                  accessibilityLabel={`סמן כהושלם: ${task.title}`}
                >
                  <View style={[styles.checkbox, task.done && styles.checkboxDone]}>
                    {task.done ? <Text style={styles.checkMark}>✓</Text> : null}
                  </View>
                </Pressable>
                <Pressable
                  onPress={() => router.push(`/task/${task.id}` as Href)}
                  style={styles.taskBody}
                  accessibilityRole="button"
                  accessibilityLabel={`ערוך משימה ${task.title}`}
                >
                  <Text style={[styles.taskTitle, task.done && styles.taskDone]} numberOfLines={2}>
                    {task.title}
                  </Text>
                  {task.dueDate ? <Text style={styles.taskMeta}>{shortDateLabel(task.dueDate)}</Text> : null}
                </Pressable>
                <View style={[styles.priorityDot, { backgroundColor: PRIORITY_COLOR[task.priority] ?? colors.textFaint }]} />
              </View>
            ))}
          </View>
        ))
      )}

      <Text style={[styles.sectionTitle, styles.sectionGap]}>פגישות ({meetingCount})</Text>
      {meetingCount === 0 ? <Text style={styles.empty}>אין פגישות בפרויקט</Text> : null}
      {meetings.upcoming.length > 0 ? (
        <>
          <Text style={styles.groupLabel}>קרובות</Text>
          <RelatedMeetingRows meetings={meetings.upcoming} onOpen={openMeeting} />
        </>
      ) : null}
      {meetings.past.length > 0 ? (
        <>
          <Text style={styles.groupLabel}>שהיו</Text>
          <RelatedMeetingRows meetings={pastShown} onOpen={openMeeting} />
          {meetings.past.length > PAST_PREVIEW ? (
            <Pressable
              onPress={() => setShowAllPast((v) => !v)}
              style={styles.linkHit}
              accessibilityRole="button"
              accessibilityState={{ expanded: showAllPast }}
            >
              <Text style={styles.link}>
                {showAllPast ? 'הצג פחות' : `הצג הכול (${meetings.past.length})`}
              </Text>
            </Pressable>
          ) : null}
        </>
      ) : null}

      {meetingNotes.length > 0 ? (
        <>
          <Pressable
            onPress={() => setNotesOpen((v) => !v)}
            style={[styles.blockHeader, styles.linkHit]}
            accessibilityRole="button"
            accessibilityState={{ expanded: notesOpen }}
          >
            <Text style={styles.sectionTitle}>סיכומי ישיבות ({meetingNotes.length})</Text>
            <Text style={styles.sectionTitle}>{notesOpen ? '▾' : '◂'}</Text>
          </Pressable>
          {notesOpen ? <MeetingNotesList notes={meetingNotes} onOpenMeeting={openMeeting} /> : null}
        </>
      ) : null}

      <Pressable onPress={onDelete} style={styles.deleteBtn} accessibilityRole="button">
        <Text style={styles.deleteText}>מחק פרויקט</Text>
      </Pressable>
    </FormSheetScaffold>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  metaRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
  metaText: { color: colors.textMuted, fontSize: 13, writingDirection: 'rtl' },
  linkHit: { minHeight: 44, justifyContent: 'center' },
  link: { color: colors.accent, fontSize: 13, writingDirection: 'rtl' },
  label: {
    color: colors.textFaint,
    fontSize: 13,
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 12,
  },
  labelRow: { flexDirection: 'row-reverse', alignItems: 'baseline', gap: 8 },
  sourceText: { color: colors.textFaint, fontSize: 11, writingDirection: 'rtl' },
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
  chips: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
  },
  chipActive: { backgroundColor: colors.accent + '22', borderColor: colors.accent + '88' },
  chipText: { color: colors.textNav, fontSize: 13, writingDirection: 'rtl' },
  chipTextActive: { color: colors.accent, fontWeight: '600' },
  blockHeader: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 16,
  },
  sectionTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  sectionGap: { marginTop: 20 },
  groupLabel: {
    color: colors.textFaint,
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 8,
  },
  empty: { color: colors.textMuted, fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  roster: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  rosterPill: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    maxWidth: '100%',
    borderRadius: radius.pill,
    backgroundColor: colors.pill,
    paddingRight: 12,
  },
  rosterLink: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8, minHeight: 44, flexShrink: 1 },
  rosterDot: { width: 8, height: 8, borderRadius: 4 },
  rosterName: { color: colors.text, fontSize: 13, writingDirection: 'rtl', flexShrink: 1 },
  rosterRemove: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  rosterRemoveText: { color: colors.textNav, fontSize: 14 },
  taskRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    minHeight: 48,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  checkHit: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  checkbox: {
    width: 26,
    height: 26,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colors.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxDone: { backgroundColor: colors.success, borderColor: colors.success },
  checkMark: { color: colors.bg, fontSize: 14, fontWeight: '700' },
  taskBody: { flex: 1, minHeight: 44, justifyContent: 'center', paddingVertical: 6 },
  taskTitle: { color: colors.text, fontSize: 15, textAlign: 'right', writingDirection: 'rtl' },
  taskDone: { color: colors.textMuted, textDecorationLine: 'line-through' },
  taskMeta: { color: colors.textFaint, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
  priorityDot: { width: 8, height: 8, borderRadius: 4 },
  error: { color: colors.error, textAlign: 'center', writingDirection: 'rtl', paddingVertical: 4 },
  deleteBtn: {
    marginTop: 32,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
    backgroundColor: colors.danger,
  },
  deleteText: { color: colors.dangerText, fontSize: 16, fontWeight: '600', writingDirection: 'rtl' },
})
