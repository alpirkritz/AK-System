import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from 'react-native'
import { Text, TextInput } from '../../components/Text'
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Card } from '../../components/Card'
import { EmptyState } from '../../components/EmptyState'
import { FilterChips } from '../../components/FilterChips'
import { useAuth } from '../../lib/auth'
import {
  fetchMeetingTypes,
  fetchPeople,
  fetchProjects,
  syncMeetingsFromCalendar,
  type MobileMeetingType,
  type MobilePerson,
  type MobileProject,
} from '../../lib/data'
import { fetchMeetingsFull, type MobileMeetingFull } from '../../lib/data-meetings'
import {
  emptyMeetingsCopy,
  endDateForWindow,
  meetingWindowPhrase,
  parseMeetingWindow,
} from '../../lib/dashboard-window'
import {
  DAYS_HE,
  NO_DATE,
  formatMeetingTitle,
  formatTimeRange,
  groupPastMeetings,
  groupUpcomingMeetings,
  isPastMeeting,
  isThisWeekMeeting,
  isTodayMeeting,
  meetingMatchesSearch,
  meetingStartMs,
  parseDayKey,
} from '../../lib/meeting-time'
import { colors, radius } from '../../lib/theme'

type TabKey = 'upcoming' | 'past' | 'needs-date'
type QuickFilter = 'all' | 'today' | 'week' | 'with-tasks'

type ListItem =
  | { kind: 'header'; key: string; label: string; count: number }
  | { kind: 'meeting'; key: string; meeting: MobileMeetingFull }

const TYPE_FALLBACK_COLOR = '#8b5cf6'
const MAX_AVATARS = 4

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function shortDate(value: string): string {
  const date = parseDayKey(value)
  return date ? date.toLocaleDateString('he-IL') : value
}

export default function MeetingsScreen() {
  const { token } = useAuth()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const params = useLocalSearchParams<{
    focus?: string
    window?: string | string[]
    new?: string | string[]
  }>()
  const focus = firstParam(params.focus)
  const newParam = firstParam(params.new)
  const meetingWindow = parseMeetingWindow(params.window)
  const listRef = useRef<FlatList<ListItem>>(null)

  const [meetings, setMeetings] = useState<MobileMeetingFull[]>([])
  const [people, setPeople] = useState<MobilePerson[]>([])
  const [projects, setProjects] = useState<MobileProject[]>([])
  const [meetingTypes, setMeetingTypes] = useState<MobileMeetingType[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<TabKey>('upcoming')
  const [search, setSearch] = useState('')
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all')
  const [recurringOnly, setRecurringOnly] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncMessage, setSyncMessage] = useState<string | null>(null)
  // Re-evaluated on every load so "past" follows the clock.
  const [now, setNow] = useState(() => new Date())
  const hasLoadedOnce = useRef(false)

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token) return
      mode === 'refresh' ? setRefreshing(true) : setLoading(true)
      setError(null)
      try {
        // Names for badges and search; the list still works when one of them fails.
        const [list, contacts, projectList, typeList] = await Promise.all([
          fetchMeetingsFull(token),
          fetchPeople(token).catch(() => null),
          fetchProjects(token).catch(() => null),
          fetchMeetingTypes(token).catch(() => null),
        ])
        setMeetings(list)
        if (contacts) setPeople(contacts)
        if (projectList) setProjects(projectList)
        if (typeList) setMeetingTypes(typeList)
        setNow(new Date())
        hasLoadedOnce.current = true
      } catch (err) {
        setError(err instanceof Error ? err.message : 'טעינת הפגישות נכשלה')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [token],
  )

  useFocusEffect(
    useCallback(() => {
      if (!token) return
      void load(hasLoadedOnce.current ? 'refresh' : 'initial')
    }, [token, load]),
  )

  // Dashboard "new meeting" shortcut (`/meetings?new=1`): open the form once, then drop the
  // param so coming back to this tab does not open it again.
  useEffect(() => {
    if (newParam !== '1') return
    router.setParams({ new: undefined })
    router.push('/meeting/new' as Href)
  }, [newParam, router])

  const peopleById = useMemo(() => new Map(people.map((p) => [p.id, p])), [people])
  const projectsById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])
  const typesById = useMemo(() => new Map(meetingTypes.map((t) => [t.id, t])), [meetingTypes])

  /** Search + the filters that apply to every tab. */
  const matchesCommon = useCallback(
    (m: MobileMeetingFull) => {
      if (recurringOnly && !m.recurring) return false
      if (quickFilter === 'with-tasks' && (m.taskIds?.length ?? 0) === 0) return false
      if (!search.trim()) return true
      return meetingMatchesSearch(
        {
          title: m.title,
          peopleNames: (m.peopleIds ?? []).map((pid) => peopleById.get(pid)?.name ?? ''),
          projectName: m.projectId ? projectsById.get(m.projectId)?.name : null,
        },
        search,
      )
    },
    [recurringOnly, quickFilter, search, peopleById, projectsById],
  )

  const { upcomingAll, pastAll, needsDateAll } = useMemo(() => {
    const dated = meetings.filter((m) => m.date !== NO_DATE)
    const byStart = (a: MobileMeetingFull, b: MobileMeetingFull) =>
      meetingStartMs(a.date, a.time) - meetingStartMs(b.date, b.time)
    return {
      upcomingAll: dated.filter((m) => !isPastMeeting(m.date, m.time, m.endTime, now)).sort(byStart),
      pastAll: dated.filter((m) => isPastMeeting(m.date, m.time, m.endTime, now)).sort((a, b) => byStart(b, a)),
      needsDateAll: meetings.filter((m) => m.date === NO_DATE),
    }
  }, [meetings, now])

  // Upcoming before the היום / השבוע quick filter — the chip counts come from here.
  const upcomingBase = useMemo(() => {
    const end = meetingWindow ? endDateForWindow(meetingWindow, now) : null
    return upcomingAll.filter((m) => (end ? m.date <= end : true)).filter(matchesCommon)
  }, [upcomingAll, meetingWindow, matchesCommon, now])

  const upcoming = useMemo(() => {
    if (quickFilter === 'today') return upcomingBase.filter((m) => isTodayMeeting(m, now))
    if (quickFilter === 'week') return upcomingBase.filter((m) => isThisWeekMeeting(m, now))
    return upcomingBase
  }, [upcomingBase, quickFilter, now])

  const past = useMemo(() => pastAll.filter(matchesCommon), [pastAll, matchesCommon])
  const needsDate = useMemo(() => needsDateAll.filter(matchesCommon), [needsDateAll, matchesCommon])

  const todayCount = useMemo(() => upcomingBase.filter((m) => isTodayMeeting(m, now)).length, [upcomingBase, now])
  const weekCount = useMemo(() => upcomingBase.filter((m) => isThisWeekMeeting(m, now)).length, [upcomingBase, now])

  // The "חסר תאריך" tab disappears with its last meeting.
  const tab: TabKey = activeTab === 'needs-date' && needsDateAll.length === 0 ? 'upcoming' : activeTab

  const items = useMemo((): ListItem[] => {
    if (tab === 'needs-date') {
      return needsDate.map((meeting) => ({ kind: 'meeting', key: meeting.id, meeting }))
    }
    const sections = tab === 'upcoming' ? groupUpcomingMeetings(upcoming, now) : groupPastMeetings(past, now)
    const out: ListItem[] = []
    for (const section of sections) {
      out.push({ kind: 'header', key: `h-${section.key}`, label: section.label, count: section.items.length })
      for (const meeting of section.items) out.push({ kind: 'meeting', key: meeting.id, meeting })
    }
    return out
  }, [tab, upcoming, past, needsDate, now])

  useEffect(() => {
    if (!focus || tab !== 'upcoming') return
    const idx = items.findIndex((item) => item.kind === 'meeting' && item.meeting.id === focus)
    if (idx < 0) return
    const timer = setTimeout(() => {
      listRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.3 })
    }, 300)
    return () => clearTimeout(timer)
  }, [focus, items, tab])

  const onSync = async () => {
    if (!token || syncing) return
    setSyncing(true)
    setSyncMessage(null)
    setError(null)
    try {
      const res = await syncMeetingsFromCalendar(token)
      setSyncMessage(`סונכרן: ${res.created} חדשות · ${res.updated} עודכנו · ${res.deleted} נמחקו`)
      await load('refresh')
    } catch {
      setSyncMessage('הסנכרון נכשל')
    } finally {
      setSyncing(false)
    }
  }

  const toggleQuick = (key: QuickFilter) => setQuickFilter((prev) => (prev === key ? 'all' : key))

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    )
  }

  const filtered = Boolean(search.trim()) || quickFilter !== 'all' || recurringOnly
  const emptyText = search.trim()
    ? 'לא נמצאו פגישות התואמות לחיפוש'
    : filtered
      ? 'אין פגישות בפילטר זה'
      : tab === 'upcoming'
        ? meetingWindow
          ? emptyMeetingsCopy(meetingWindow)
          : 'אין פגישות קרובות'
        : tab === 'past'
          ? 'אין פגישות קודמות'
          : 'אין פגישות ללא תאריך'

  const chipItems = [
    ...(tab === 'upcoming'
      ? [
          { key: 'today', label: `היום (${todayCount})` },
          { key: 'week', label: `השבוע (${weekCount})` },
        ]
      : []),
    { key: 'with-tasks', label: 'עם משימות' },
    { key: 'recurring', label: '↻ חוזרות' },
  ]
  const selectedChips = [
    ...(quickFilter !== 'all' ? [quickFilter] : []),
    ...(recurringOnly ? ['recurring'] : []),
  ]

  const renderMeeting = (m: MobileMeetingFull) => {
    const highlighted = focus === m.id
    const isPast = tab === 'past'
    const project = m.projectId ? projectsById.get(m.projectId) : undefined
    const type = m.typeId ? typesById.get(m.typeId) : undefined
    const typeColor = type?.color ?? TYPE_FALLBACK_COLOR
    const attendees = (m.peopleIds ?? [])
      .map((pid) => peopleById.get(pid))
      .filter((p): p is MobilePerson => Boolean(p))
    const taskCount = m.taskIds?.length ?? 0
    const hasDate = m.date !== NO_DATE
    return (
      <Card
        style={[styles.card, highlighted && styles.cardFocused]}
        onPress={() => router.push(`/meeting/${m.id}` as Href)}
        accessibilityLabel={`פגישה ${m.title}`}
      >
        <View style={styles.cardTop}>
          <Text style={[styles.title, isPast && styles.titlePast]}>{formatMeetingTitle(m.title)}</Text>
          {attendees.length > 0 ? (
            <View style={styles.avatars}>
              {attendees.slice(0, MAX_AVATARS).map((p) => {
                const color = p.color ?? colors.accent
                return (
                  <View
                    key={p.id}
                    style={[styles.avatar, { backgroundColor: color + '22', borderColor: color + '33' }]}
                  >
                    <Text style={[styles.avatarText, { color }]}>{p.name.slice(0, 1)}</Text>
                  </View>
                )
              })}
              {attendees.length > MAX_AVATARS ? (
                <Text style={styles.moreAvatars}>+{attendees.length - MAX_AVATARS}</Text>
              ) : null}
            </View>
          ) : null}
        </View>

        {isPast || m.source === 'manual' || project || type ? (
          <View style={styles.badgeRow}>
            {isPast ? (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>עבר</Text>
              </View>
            ) : null}
            {m.source === 'manual' ? (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>ידני</Text>
              </View>
            ) : null}
            {project ? (
              <View style={[styles.badge, styles.badgeAccent]}>
                <Text style={[styles.badgeText, { color: colors.accent }]} numberOfLines={1}>
                  📁 {project.name}
                </Text>
              </View>
            ) : null}
            {type ? (
              <View style={[styles.badge, { backgroundColor: typeColor + '22', borderColor: typeColor + '33' }]}>
                <Text style={[styles.badgeText, { color: typeColor }]} numberOfLines={1}>
                  {type.name}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}

        <View style={styles.metaRow}>
          <Text style={styles.meta}>
            📅 {hasDate ? `${shortDate(m.date)} · ${formatTimeRange(m.time, m.endTime)}` : 'חסר תאריך'}
          </Text>
          {m.recurring ? (
            <View style={styles.pill}>
              <Text style={styles.pillText}>↻ {DAYS_HE[m.recurrenceDay ?? ''] ?? 'שבועי'}</Text>
            </View>
          ) : null}
          <Text style={styles.meta}>◻ {taskCount} משימות</Text>
        </View>
      </Card>
    )
  }

  return (
    <View style={styles.flex}>
      <View style={styles.actionRow}>
        <Pressable
          onPress={() => void onSync()}
          disabled={syncing}
          accessibilityRole="button"
          accessibilityLabel="סנכרן מיומן"
          style={[styles.syncBtn, syncing && styles.syncBtnDisabled]}
        >
          {syncing ? <ActivityIndicator size="small" color={colors.accent} /> : null}
          <Text style={styles.syncBtnText}>{syncing ? 'מסנכרן…' : 'סנכרן מיומן'}</Text>
        </Pressable>
        <Pressable
          onPress={() => router.push('/record' as Href)}
          accessibilityRole="button"
          accessibilityLabel="הקלט שיחה"
          style={styles.syncBtn}
        >
          <Text style={styles.syncBtnText}>הקלט שיחה</Text>
        </Pressable>
      </View>

      {syncMessage ? <Text style={styles.notice}>{syncMessage}</Text> : null}

      <View style={styles.searchWrap}>
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="חיפוש פגישות..."
          placeholderTextColor={colors.textFaint}
          style={styles.searchInput}
          textAlign="right"
          returnKeyType="search"
          autoCorrect={false}
          accessibilityLabel="חיפוש פגישות"
        />
        {search ? (
          <Pressable
            onPress={() => setSearch('')}
            style={styles.searchClear}
            accessibilityRole="button"
            accessibilityLabel="נקה חיפוש"
          >
            <Text style={styles.searchClearText}>×</Text>
          </Pressable>
        ) : null}
      </View>

      {/* Tab switcher */}
      <View style={styles.tabRow}>
        <Pressable
          style={[styles.tab, tab === 'upcoming' && styles.tabActive]}
          onPress={() => setActiveTab('upcoming')}
          accessibilityRole="button"
          accessibilityLabel="הצג פגישות קרובות"
          accessibilityState={{ selected: tab === 'upcoming' }}
        >
          <Text style={[styles.tabText, tab === 'upcoming' && styles.tabTextActive]}>
            קרובות{upcoming.length > 0 ? ` (${upcoming.length})` : ''}
          </Text>
        </Pressable>
        <Pressable
          style={[styles.tab, tab === 'past' && styles.tabActive]}
          onPress={() => setActiveTab('past')}
          accessibilityRole="button"
          accessibilityLabel="הצג פגישות שעברו"
          accessibilityState={{ selected: tab === 'past' }}
        >
          <Text style={[styles.tabText, tab === 'past' && styles.tabTextActive]}>
            עברו{past.length > 0 ? ` (${past.length})` : ''}
          </Text>
        </Pressable>
        {needsDateAll.length > 0 ? (
          <Pressable
            style={[styles.tab, styles.tabWarning, tab === 'needs-date' && styles.tabWarningActive]}
            onPress={() => setActiveTab('needs-date')}
            accessibilityRole="button"
            accessibilityLabel="הצג פגישות ללא תאריך"
            accessibilityState={{ selected: tab === 'needs-date' }}
          >
            <Text style={[styles.tabText, styles.tabWarningText, tab === 'needs-date' && styles.tabTextActive]}>
              ⚠️ חסר תאריך ({needsDateAll.length})
            </Text>
          </Pressable>
        ) : null}
      </View>

      {meetingWindow && tab === 'upcoming' ? (
        <Pressable
          onPress={() => router.setParams({ window: '' })}
          style={styles.windowBanner}
          accessibilityRole="button"
          accessibilityLabel="הצג את כל הפגישות הקרובות"
        >
          <Text style={styles.windowBannerText}>
            פגישות {meetingWindowPhrase(meetingWindow)} · הצג הכל
          </Text>
        </Pressable>
      ) : null}

      <FilterChips
        items={chipItems}
        selectedKeys={selectedChips}
        onSelect={(key) => {
          if (key === 'recurring') setRecurringOnly((v) => !v)
          else toggleQuick(key as QuickFilter)
        }}
      />

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <FlatList
        ref={listRef}
        data={items}
        keyExtractor={(item) => item.key}
        contentContainerStyle={[styles.list, { paddingBottom: 88 + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => load('refresh')} tintColor={colors.accent} />
        }
        onScrollToIndexFailed={(info) => {
          setTimeout(() => {
            listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: true })
          }, 100)
        }}
        ListEmptyComponent={<EmptyState icon="📅" text={emptyText} />}
        renderItem={({ item }) =>
          item.kind === 'header' ? (
            <View style={styles.sectionHeader} accessibilityRole="header">
              <Text style={styles.sectionTitle}>{item.label}</Text>
              <Text style={styles.sectionCount}>{item.count}</Text>
            </View>
          ) : (
            renderMeeting(item.meeting)
          )
        }
      />

      <Pressable
        style={[styles.fab, { bottom: 16 + insets.bottom }]}
        onPress={() => router.push('/meeting/new' as Href)}
        accessibilityRole="button"
        accessibilityLabel="פגישה חדשה"
      >
        <Text style={styles.fabPlus}>+</Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  actionRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingTop: 12 },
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
  searchWrap: { paddingHorizontal: 16, paddingTop: 10, justifyContent: 'center' },
  searchInput: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    // Room for the clear button on the left edge.
    paddingLeft: 44,
    paddingRight: 14,
    paddingVertical: 10,
    minHeight: 44,
    color: colors.text,
    fontSize: 15,
    writingDirection: 'rtl',
  },
  searchClear: {
    position: 'absolute',
    left: 16,
    bottom: 0,
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchClearText: { color: colors.textMuted, fontSize: 22, lineHeight: 26 },
  tabRow: {
    flexDirection: 'row-reverse',
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 8,
  },
  tab: {
    flex: 1,
    maxWidth: 180,
    minHeight: 44,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 12,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabActive: {
    backgroundColor: colors.accent,
  },
  tabWarning: { borderWidth: 1, borderColor: colors.warning },
  tabWarningActive: { backgroundColor: colors.warning },
  tabWarningText: { color: colors.warning },
  tabText: {
    color: colors.textMuted,
    fontSize: 14,
    fontWeight: '500',
    writingDirection: 'rtl',
    textAlign: 'center',
  },
  tabTextActive: {
    color: colors.bg,
    fontWeight: '600',
  },
  windowBanner: {
    marginHorizontal: 16,
    marginBottom: 4,
    minHeight: 44,
    justifyContent: 'center',
  },
  windowBannerText: {
    color: colors.accent,
    fontSize: 14,
    fontWeight: '600',
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  list: { paddingHorizontal: 16, flexGrow: 1 },
  sectionHeader: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
    marginBottom: 8,
  },
  sectionTitle: {
    color: colors.textFaint,
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  sectionCount: { color: colors.textFaint, fontSize: 12 },
  card: { padding: 14, marginBottom: 10, gap: 8 },
  cardFocused: { borderColor: colors.accent, borderWidth: 2 },
  cardTop: {
    flexDirection: 'row-reverse',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  title: { color: colors.text, fontSize: 16, fontWeight: '600', flex: 1, textAlign: 'right', writingDirection: 'rtl' },
  titlePast: { color: '#c5d0e6' },
  avatars: { flexDirection: 'row-reverse', alignItems: 'center', gap: 4 },
  avatar: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 11, fontWeight: '700' },
  moreAvatars: { color: colors.textFaint, fontSize: 11 },
  badgeRow: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 6 },
  badge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: '#ffffff10',
    maxWidth: '100%',
  },
  badgeAccent: { backgroundColor: colors.accent + '22', borderColor: colors.accent + '33' },
  badgeText: { color: colors.textMuted, fontSize: 10, writingDirection: 'rtl' },
  metaRow: { flexDirection: 'row-reverse', alignItems: 'center', flexWrap: 'wrap', gap: 10 },
  meta: { color: colors.textFaint, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
  pill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.pill,
    backgroundColor: colors.pill,
  },
  pillText: { color: colors.textMuted, fontSize: 11, writingDirection: 'rtl' },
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
