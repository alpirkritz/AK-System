import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from 'react-native'
import { Text, TextInput } from '../../components/Text'
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter, type Href } from 'expo-router'
import { ArrowUpDown } from 'lucide-react-native'
import { EmptyState } from '../../components/EmptyState'
import { OptionPickerSheet } from '../../components/OptionPickerSheet'
import { FilterChips, type FilterChipItem } from '../../components/FilterChips'
import { StatusPill } from '../../components/StatusPill'
import { useAuth } from '../../lib/auth'
import {
  fetchNotionConfigured,
  fetchSelfPerson,
  fetchMeetings,
  fetchProjects,
  fetchTasks,
  fetchWorkspaces,
  syncTasksFromNotion,
  toggleTaskDone,
  deleteTask,
  type MobileTask,
  type MobileWorkspace,
} from '../../lib/data'
import { isMyTask } from '../../lib/my-tasks'
import {
  DEFAULT_TASKS_PAGE_SORT,
  groupTasksByDueState,
  parseTaskSortPref,
  sortTasksBy,
  TASK_SORT_KEYS,
  TASK_SORT_LABELS,
  type TaskSortKey,
  type TaskSortPref,
} from '../../lib/sort-tasks'
import { createTrpcClient } from '../../lib/trpc'
import { dueDay, isOverdueOpenTask } from '../../lib/task-due'
import { colors, radius, PRIORITY_COLOR, PRIORITY_LABEL, STATUS_COLOR } from '../../lib/theme'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

type StatusFilter = 'open' | 'overdue' | 'done' | 'cancelled' | 'all'
type OwnerFilter = 'me' | 'all'

const STATUS_FILTERS: StatusFilter[] = ['open', 'overdue', 'done', 'cancelled', 'all']

function filterFromParam(value: string | string[] | undefined): StatusFilter | null {
  const raw = Array.isArray(value) ? value[0] : value
  return STATUS_FILTERS.find((filter) => filter === raw) ?? null
}

function effectiveStatus(t: MobileTask): string {
  return t.status ?? (t.done ? 'done' : 'not_started')
}

export default function TasksScreen() {
  const { token } = useAuth()
  const router = useRouter()
  const navigation = useNavigation()
  const insets = useSafeAreaInsets()
  const { filter: filterParam } = useLocalSearchParams<{ filter?: string | string[] }>()
  const [tasks, setTasks] = useState<MobileTask[]>([])
  const [workspaces, setWorkspaces] = useState<MobileWorkspace[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<StatusFilter>(() => filterFromParam(filterParam) ?? 'open')
  const [owner, setOwner] = useState<OwnerFilter>('me')
  const [selfId, setSelfId] = useState<string | null>(null)
  const [workspaceId, setWorkspaceId] = useState<string | 'all'>('all')
  const [notionConfigured, setNotionConfigured] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncMessage, setSyncMessage] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<TaskSortPref>(DEFAULT_TASKS_PAGE_SORT)
  const [sortOpen, setSortOpen] = useState(false)
  const [projectNames, setProjectNames] = useState<Map<string, string>>(new Map())
  const [meetingTitles, setMeetingTitles] = useState<Map<string, string>>(new Map())
  const hasLoadedOnce = useRef(false)

  useEffect(() => {
    const next = filterFromParam(filterParam)
    if (next) setFilter(next)
  }, [filterParam])

  useEffect(() => {
    navigation.setOptions({ title: filter === 'overdue' ? 'משימות באיחור' : 'משימות' })
  }, [navigation, filter])

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token) return
      mode === 'refresh' ? setRefreshing(true) : setLoading(true)
      setError(null)
      try {
        const [t, w, notion, self] = await Promise.all([
          fetchTasks(token),
          fetchWorkspaces(token),
          fetchNotionConfigured(token).catch(() => false),
          fetchSelfPerson(token),
        ])
        setTasks(t)
        setWorkspaces(w)
        setNotionConfigured(notion)
        setSelfId(self.id)
        // Row context and the saved sort are extras: never block the list on them.
        void fetchProjects(token)
          .then((list) => setProjectNames(new Map(list.map((p) => [p.id, p.name]))))
          .catch(() => {})
        void fetchMeetings(token)
          .then((list) => setMeetingTitles(new Map(list.map((m) => [m.id, m.title]))))
          .catch(() => {})
        if (!hasLoadedOnce.current) {
          void createTrpcClient(token)
            .settings.listSort.get.query()
            .then((res: { prefs?: { tasksPage?: unknown } }) =>
              setSort(parseTaskSortPref(res?.prefs?.tasksPage, DEFAULT_TASKS_PAGE_SORT)),
            )
            .catch(() => {})
        }
        hasLoadedOnce.current = true
      } catch (err) {
        setError(err instanceof Error ? err.message : 'טעינת המשימות נכשלה')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [token],
  )

  const onSync = async () => {
    if (!token || syncing) return
    setSyncing(true)
    setSyncMessage(null)
    setError(null)
    try {
      const res = await syncTasksFromNotion(token)
      const imported = res.tasksCreated + res.tasksUpdated
      setSyncMessage(
        res.errors.length > 0
          ? `יובאו ${imported} משימות · ${res.errors.length} שגיאות`
          : `יובאו ${imported} משימות מ-Notion`,
      )
      await load('refresh')
    } catch {
      setSyncMessage('הסנכרון נכשל')
    } finally {
      setSyncing(false)
    }
  }

  useFocusEffect(
    useCallback(() => {
      if (!token) return
      void load(hasLoadedOnce.current ? 'refresh' : 'initial')
    }, [token, load]),
  )

  const workspaceById = useMemo(() => {
    const map = new Map<string, MobileWorkspace>()
    for (const w of workspaces) map.set(w.id, w)
    return map
  }, [workspaces])

  const onToggle = async (id: string) => {
    if (!token) return
    const prev = tasks.find((t) => t.id === id)
    if (!prev) return
    const nextDone = !prev.done
    const nextStatus = nextDone ? 'done' : 'not_started'
    setTasks((list) =>
      list.map((t) => (t.id === id ? { ...t, done: nextDone, status: nextStatus } : t)),
    )
    try {
      const result = await toggleTaskDone(token, id)
      setTasks((list) =>
        list.map((t) =>
          t.id === id
            ? {
                ...t,
                done: result.done,
                status: result.status ?? nextStatus,
                notionStatusRaw: result.notionStatusRaw ?? t.notionStatusRaw,
              }
            : t,
        ),
      )
      if (result.notionSync && !result.notionSync.ok) {
        setError('עודכן מקומית, אבל העדכון ל-Notion נכשל')
      }
    } catch {
      setTasks((list) => list.map((t) => (t.id === id ? prev : t)))
      setError('לא הצלחתי לעדכן את המשימה')
    }
  }

  const onDelete = (task: MobileTask) => {
    Alert.alert('מחיקת משימה', `למחוק את "${task.title}"?`, [
      { text: 'ביטול', style: 'cancel' },
      {
        text: 'מחק',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            if (!token) return
            const prev = tasks
            setTasks((list) => list.filter((t) => t.id !== task.id))
            try {
              await deleteTask(token, task.id)
            } catch {
              setTasks(prev)
              setError('מחיקה נכשלה')
            }
          })()
        },
      },
    ])
  }

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    const filtered = tasks.filter((t) => {
      const st = effectiveStatus(t)
      if (filter === 'overdue' && !isOverdueOpenTask(t)) return false
      if (filter === 'open' && (st === 'done' || st === 'cancelled')) return false
      if (filter === 'done' && st !== 'done') return false
      if (filter === 'cancelled' && st !== 'cancelled') return false
      if (workspaceId !== 'all' && t.workspaceId !== workspaceId) return false
      if (owner === 'me' && !isMyTask(t.assigneeId, selfId)) return false
      if (q && !t.title.toLowerCase().includes(q)) return false
      return true
    })
    const showHeaders = filter === 'open' || filter === 'all'
    const groups = groupTasksByDueState(sortTasksBy(filtered, sort))
    const rows: Array<
      | { kind: 'header'; id: string; label: string }
      | { kind: 'task'; id: string; task: MobileTask }
    > = []
    for (const group of groups) {
      if (showHeaders) rows.push({ kind: 'header', id: `header-${group.key}`, label: group.label })
      for (const task of group.tasks) rows.push({ kind: 'task', id: task.id, task })
    }
    return rows
  }, [tasks, filter, workspaceId, search, owner, selfId, sort])

  const ownerFilters: FilterChipItem[] = [
    { key: 'me', label: 'שלי' },
    { key: 'all', label: 'כולם' },
  ]

  const filters: FilterChipItem[] = [
    { key: 'open', label: 'פתוחות' },
    { key: 'overdue', label: 'באיחור', color: colors.coral },
    { key: 'done', label: 'הושלמו' },
    { key: 'cancelled', label: 'בוטלו' },
    { key: 'all', label: 'הכל' },
  ]

  const workspaceFilters: FilterChipItem[] = [
    { key: 'all', label: 'כל העולמות' },
    ...workspaces.map((w) => ({ key: w.id, label: w.name })),
  ]

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    )
  }

  return (
    <View style={styles.flex}>
      {notionConfigured ? (
        <View style={styles.actionRow}>
          <Pressable
            onPress={() => void onSync()}
            disabled={syncing}
            accessibilityRole="button"
            accessibilityLabel="סנכרן משימות מ-Notion"
            accessibilityState={{ disabled: syncing }}
            style={[styles.syncBtn, syncing && styles.syncBtnDisabled]}
          >
            {syncing ? <ActivityIndicator size="small" color={colors.accent} /> : null}
            <Text style={styles.syncBtnText}>{syncing ? 'מסנכרן…' : 'סנכרן מ-Notion'}</Text>
          </Pressable>
        </View>
      ) : null}

      {syncMessage ? <Text style={styles.notice}>{syncMessage}</Text> : null}

      <View style={styles.searchWrap}>
        <TextInput
          style={styles.search}
          value={search}
          onChangeText={setSearch}
          placeholder="חיפוש משימה…"
          placeholderTextColor={colors.textFaint}
          textAlign="right"
        />
        <Pressable
          onPress={() => setSortOpen(true)}
          style={styles.sortBtn}
          accessibilityRole="button"
          accessibilityLabel={`מיון: ${TASK_SORT_LABELS[sort.primary]}`}
        >
          <ArrowUpDown size={18} strokeWidth={2} color={colors.textNav} />
        </Pressable>
      </View>

      <FilterChips
        items={ownerFilters}
        selectedKey={owner}
        onSelect={(key) => setOwner(key === 'all' ? 'all' : 'me')}
      />

      {/* Status + workspace chips scroll sideways: on a folded phone the wrapping
          rows pushed the first task below the fold. */}
      <FilterChips
        items={filters}
        selectedKey={filter}
        scrollable
        onSelect={(key) => {
          const next = filterFromParam(key) ?? 'open'
          setFilter(next)
          router.setParams({ filter: next })
        }}
      />

      {workspaces.length > 0 ? (
        <FilterChips
          items={workspaceFilters}
          selectedKey={workspaceId}
          scrollable
          onSelect={setWorkspaceId}
        />
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <FlatList
        data={visible}
        keyExtractor={(row) => row.id}
        contentContainerStyle={[styles.list, { paddingBottom: 88 + insets.bottom }]}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => load('refresh')} tintColor={colors.accent} />
        }
        ListEmptyComponent={
          <EmptyState
            icon="✓"
            iconColor={colors.success}
            text={
              owner === 'me' && filter === 'open'
                ? 'אין משימות שמוקצות אליך'
                : filter === 'overdue'
                  ? 'אין משימות באיחור'
                  : filter === 'open'
                    ? 'אין משימות פתוחות'
                    : 'אין משימות להצגה'
            }
            hint={
              owner === 'me' && filter === 'open'
                ? 'משימות של אחרים נמצאות תחת ״כולם״.'
                : filter === 'overdue'
                  ? 'אין תאריך שעבר. אפשר לעבור ל״פתוחות״.'
                  : undefined
            }
          />
        }
        renderItem={({ item }) => {
          if (item.kind === 'header') {
            return <Text style={styles.groupLabel}>{item.label}</Text>
          }
          const task = item.task
          const st = effectiveStatus(task)
          const isCancelled = st === 'cancelled'
          const workspace = task.workspaceId ? workspaceById.get(task.workspaceId) : null
          return (
            <View style={styles.taskRow}>
              <Pressable
                onPress={() => {
                  void onToggle(task.id)
                }}
                hitSlop={8}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: task.done }}
                accessibilityLabel={
                  isCancelled
                    ? 'שחזר משימה שבוטלה'
                    : task.done
                      ? 'סמן כלא בוצע'
                      : 'סמן כבוצע'
                }
                style={[
                  styles.checkbox,
                  task.done && styles.checkboxChecked,
                  isCancelled && styles.checkboxCancelled,
                ]}
              >
                {task.done ? (
                  <Text style={styles.checkMark}>{isCancelled ? '✕' : '✓'}</Text>
                ) : null}
              </Pressable>
              <Pressable
                style={styles.taskBody}
                onPress={() => router.push(`/task/${task.id}` as Href)}
                onLongPress={() => onDelete(task)}
                accessibilityRole="button"
                accessibilityLabel={`פרטי משימה: ${task.title}`}
                accessibilityHint="לחיצה ארוכה למחיקה"
              >
                <Text style={[styles.taskTitle, task.done && styles.taskTitleDone]}>
                  {task.title}
                </Text>
                <View style={styles.metaRow}>
                  <StatusPill status={st} />
                  {workspace ? (
                    <Text style={styles.taskMeta}>{workspace.name}</Text>
                  ) : null}
                  {task.projectId && projectNames.get(task.projectId) ? (
                    <View style={styles.contextPill}>
                      <Text style={styles.contextPillText} numberOfLines={1}>
                        {projectNames.get(task.projectId)}
                      </Text>
                    </View>
                  ) : null}
                  {task.meetingId && meetingTitles.get(task.meetingId) ? (
                    <View style={styles.contextPill}>
                      <Text style={styles.contextPillText} numberOfLines={1}>
                        {meetingTitles.get(task.meetingId)}
                      </Text>
                    </View>
                  ) : null}
                  {dueDay(task.dueDate) ? (
                    <Text style={[styles.taskMeta, isOverdueOpenTask(task) && styles.taskMetaOverdue]}>
                      {isOverdueOpenTask(task) ? 'באיחור · ' : ''}
                      {new Date(`${dueDay(task.dueDate)}T00:00:00`).toLocaleDateString('he-IL')}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
              {/* Priority as a dot only — the text label stole ~56px from every title on the cover screen */}
              <View
                accessibilityLabel={`עדיפות ${PRIORITY_LABEL[task.priority] ?? ''}`}
                style={[
                  styles.priorityDot,
                  { backgroundColor: PRIORITY_COLOR[task.priority] ?? colors.textMuted },
                ]}
              />
            </View>
          )
        }}
      />

      <Pressable
        style={[styles.fab, { bottom: 16 + insets.bottom }]}
        onPress={() => router.push('/task/new' as Href)}
        accessibilityRole="button"
        accessibilityLabel="הוסף משימה"
      >
        <Text style={styles.fabPlus}>+</Text>
      </Pressable>

      <OptionPickerSheet
        visible={sortOpen}
        title="מיון"
        options={TASK_SORT_KEYS.map((key) => ({ id: key, label: TASK_SORT_LABELS[key] }))}
        selected={[sort.primary]}
        searchPlaceholder="חיפוש מיון…"
        onChange={(ids) => {
          const primary = ids[0] as TaskSortKey | undefined
          if (!primary) return
          // Keep the saved tie-breaker unless it is the key just chosen.
          setSort((prev) => ({
            primary,
            thenBy: prev.thenBy === primary ? prev.primary : prev.thenBy,
          }))
        }}
        onClose={() => setSortOpen(false)}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  actionRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  syncBtn: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
  },
  syncBtnDisabled: { opacity: 0.6 },
  syncBtnText: { color: colors.accent, fontSize: 14, fontWeight: '600', writingDirection: 'rtl' },
  notice: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'center',
    writingDirection: 'rtl',
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  searchWrap: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 4,
  },
  sortBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.border,
  },
  contextPill: {
    maxWidth: 140,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.pill,
  },
  contextPillText: { color: colors.textMuted, fontSize: 11, writingDirection: 'rtl' },
  search: {
    flex: 1,
    backgroundColor: colors.surfaceHover,
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 15,
  },
  list: { paddingHorizontal: 16, flexGrow: 1 },
  taskRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  checkbox: {
    width: 44,
    height: 44,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxChecked: {
    backgroundColor: colors.success,
    borderColor: colors.success,
  },
  checkboxCancelled: {
    backgroundColor: STATUS_COLOR.cancelled,
    borderColor: STATUS_COLOR.cancelled,
  },
  checkMark: { color: colors.bg, fontSize: 16, fontWeight: '700' },
  taskBody: { flex: 1, gap: 4 },
  taskTitle: { color: colors.text, fontSize: 15, textAlign: 'right', writingDirection: 'rtl' },
  taskTitleDone: { color: colors.textMuted, textDecorationLine: 'line-through' },
  metaRow: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  groupLabel: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 14,
    marginBottom: 4,
    paddingHorizontal: 16,
  },
  taskMeta: { color: colors.textMuted, fontSize: 12, writingDirection: 'rtl' },
  taskMetaOverdue: { color: colors.coral },
  priorityDot: { width: 8, height: 8, borderRadius: 4 },
  error: { color: colors.error, textAlign: 'center', padding: 8, writingDirection: 'rtl' },
  fab: {
    position: 'absolute',
    left: 20,
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  fabPlus: { color: colors.bg, fontSize: 32, fontWeight: '400', lineHeight: 34 },
})
