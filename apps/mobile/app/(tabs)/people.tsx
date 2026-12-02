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
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Text, TextInput } from '../../components/Text'
import { useFocusEffect, useRouter, type Href } from 'expo-router'
import { Card } from '../../components/Card'
import { EmptyState } from '../../components/EmptyState'
import { FilterChips, type FilterChipItem } from '../../components/FilterChips'
import { IdentityQueueCard } from '../../components/IdentityQueueCard'
import { useBringFocusedFieldIntoView } from '../../components/KeyboardSafe'
import { SectionHeader } from '../../components/SectionHeader'
import { useAuth } from '../../lib/auth'
import {
  confirmPerson,
  fetchRelationshipFlags,
  fetchReviewQueue,
  ignorePerson,
  type MobileRelationshipFlag,
  type MobileReviewPerson,
} from '../../lib/data'
import {
  fetchPeopleFilterOptions,
  fetchPeoplePage,
  mergePeople,
  type MobilePeopleFilterOptions,
  type MobilePersonFull,
} from '../../lib/data-people'
import {
  EMPTY_PEOPLE_FILTERS,
  LAST_CONTACT_PRESETS,
  PEOPLE_SORT_LABEL,
  appendPage,
  buildPeopleQuery,
  isAllQuickFilter,
  nextSort,
  shortDateLabel,
  type PeopleFilters,
  type PeopleSortDir,
  type PeopleSortField,
} from '../../lib/people-helpers'
import { colors, radius } from '../../lib/theme'

const SORT_FIELDS: PeopleSortField[] = ['name', 'company', 'lastContact']
const EMPTY_OPTIONS: MobilePeopleFilterOptions = { tags: [], companies: [], goals: [], roles: [], expertIn: [] }

type ListFilters = Omit<PeopleFilters, 'search'>
const NO_FILTERS: ListFilters = {
  tags: EMPTY_PEOPLE_FILTERS.tags,
  goal: EMPTY_PEOPLE_FILTERS.goal,
  contactNow: EMPTY_PEOPLE_FILTERS.contactNow,
  lastContactPreset: EMPTY_PEOPLE_FILTERS.lastContactPreset,
}

export default function PeopleScreen() {
  const { token } = useAuth()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const listRef = useRef<FlatList<MobilePersonFull>>(null)
  // The identity-queue card in the list header has a search field.
  useBringFocusedFieldIntoView(listRef)

  const [people, setPeople] = useState<MobilePersonFull[]>([])
  const [total, setTotal] = useState(0)
  const [reviewQueue, setReviewQueue] = useState<MobileReviewPerson[]>([])
  const [flags, setFlags] = useState<{ cooling: MobileRelationshipFlag[]; warming: MobileRelationshipFlag[] }>({ cooling: [], warming: [] })
  const [options, setOptions] = useState<MobilePeopleFilterOptions>(EMPTY_OPTIONS)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [filters, setFilters] = useState<ListFilters>(NO_FILTERS)
  const [sort, setSort] = useState<{ sortBy: PeopleSortField; sortDir: PeopleSortDir }>({ sortBy: 'name', sortDir: 'asc' })
  const [panelOpen, setPanelOpen] = useState(false)
  const [acting, setActing] = useState<string | null>(null)
  const hasLoadedOnce = useRef(false)
  /** Pages currently on screen; a refresh reloads all of them so the list keeps its length. */
  const pagesLoaded = useRef(1)
  /** Bumped on every list request; a response to an older request is dropped. */
  const requestSeq = useRef(0)

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])

  const activeFilters: PeopleFilters = useMemo(
    () => ({ ...filters, search: debouncedSearch }),
    [filters, debouncedSearch],
  )

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token) return
      const seq = ++requestSeq.current
      // A new query starts from the first page; a refresh keeps what was already paged in.
      const pages = mode === 'refresh' ? pagesLoaded.current : 1
      mode === 'refresh' ? setRefreshing(true) : setLoading(true)
      setError(null)
      try {
        const [pageResults, queue, relationship, filterOptions] = await Promise.all([
          Promise.all(
            Array.from({ length: pages }, (_, i) =>
              fetchPeoplePage(token, buildPeopleQuery(activeFilters, sort, i + 1)),
            ),
          ),
          fetchReviewQueue(token),
          fetchRelationshipFlags(token).catch(() => ({ cooling: [], warming: [] })),
          fetchPeopleFilterOptions(token).catch(() => null),
        ])
        if (seq !== requestSeq.current) return
        const items = pageResults.reduce<MobilePersonFull[]>((acc, page) => appendPage(acc, page.items), [])
        setPeople(items)
        setTotal(pageResults[0]?.total ?? items.length)
        pagesLoaded.current = pages
        setReviewQueue(queue)
        setFlags(relationship)
        if (filterOptions) setOptions(filterOptions)
        hasLoadedOnce.current = true
      } catch (err) {
        if (seq !== requestSeq.current) return
        setError(err instanceof Error ? err.message : 'טעינת אנשי הקשר נכשלה')
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false)
          setRefreshing(false)
          setLoadingMore(false)
        }
      }
    },
    [token, activeFilters, sort],
  )

  // Initial load, and reload whenever the search term, a filter or the sort changes.
  useEffect(() => {
    void load()
  }, [load])

  // Refetch on every focus too — e.g. coming back from editing a contact on
  // person/[id].tsx via router.back() must not leave this list stale. Skipped
  // on the very first focus since the effect above already covers that load.
  // Goes through a ref so a filter change (a new `load`) does not also fire a focus refresh.
  const loadRef = useRef(load)
  useEffect(() => {
    loadRef.current = load
  }, [load])
  useFocusEffect(
    useCallback(() => {
      if (!token || !hasLoadedOnce.current) return
      void loadRef.current('refresh')
    }, [token]),
  )

  const loadMore = async () => {
    if (!token || loading || refreshing || loadingMore) return
    if (people.length === 0 || people.length >= total) return
    const seq = ++requestSeq.current
    const nextPage = pagesLoaded.current + 1
    setLoadingMore(true)
    try {
      const res = await fetchPeoplePage(token, buildPeopleQuery(activeFilters, sort, nextPage))
      if (seq !== requestSeq.current) return
      setPeople((prev) => appendPage(prev, res.items))
      // An empty page means the list ended early (rows were removed meanwhile): stop asking.
      setTotal(res.items.length === 0 ? people.length : res.total)
      pagesLoaded.current = nextPage
    } catch {
      if (seq === requestSeq.current) setError('טעינת המשך הרשימה נכשלה')
    } finally {
      if (seq === requestSeq.current) setLoadingMore(false)
    }
  }

  const onConfirm = async (id: string) => {
    if (!token || acting) return
    setActing(id)
    try {
      await confirmPerson(token, id)
      await load('refresh')
    } catch {
      setError('אישור נכשל')
    } finally {
      setActing(null)
    }
  }

  const onIgnore = async (id: string) => {
    if (!token || acting) return
    setActing(id)
    try {
      await ignorePerson(token, id)
      await load('refresh')
    } catch {
      setError('התעלמות נכשלה')
    } finally {
      setActing(null)
    }
  }

  const runMerge = async (fromId: string, toId: string) => {
    if (!token || acting) return
    setActing(fromId)
    try {
      await mergePeople(token, fromId, toId)
      await load('refresh')
    } catch {
      setError('המיזוג נכשל')
    } finally {
      setActing(null)
    }
  }

  /** With a suggested match the merge is one confirm away; otherwise the target is picked on the person card. */
  const onMerge = (item: MobileReviewPerson) => {
    const match = item.suggestedMatch
    if (!match) {
      router.push(`/person/${item.id}?merge=1` as Href)
      return
    }
    Alert.alert('מיזוג אנשי קשר', `למזג את ${item.name} לתוך ${match.name}?`, [
      { text: 'ביטול', style: 'cancel' },
      { text: 'מזג', onPress: () => void runMerge(item.id, match.id) },
    ])
  }

  const warmthById = new Map<string, 'warming' | 'cooling'>()
  for (const p of flags.cooling) warmthById.set(p.personId, 'cooling')
  for (const p of flags.warming) warmthById.set(p.personId, 'warming')

  const quickChips: FilterChipItem[] = [
    { key: 'all', label: 'הכל' },
    { key: 'contactNow', label: 'קשר עכשיו' },
    ...options.goals.map((g) => ({ key: `goal:${g}`, label: g })),
  ]
  const quickSelected = [
    ...(isAllQuickFilter(activeFilters) ? ['all'] : []),
    ...(filters.contactNow ? ['contactNow'] : []),
    ...(filters.goal ? [`goal:${filters.goal}`] : []),
  ]
  const onQuickSelect = (key: string) => {
    if (key === 'all') {
      setFilters(NO_FILTERS)
    } else if (key === 'contactNow') {
      setFilters((f) => ({ ...f, contactNow: !f.contactNow }))
    } else if (key.startsWith('goal:')) {
      const goal = key.slice('goal:'.length)
      setFilters((f) => ({ ...f, goal: f.goal === goal ? '' : goal }))
    }
  }

  const panelActive =
    sort.sortBy !== 'name' || sort.sortDir !== 'asc' || filters.tags.length > 0 || !!filters.lastContactPreset

  const reviewSection =
    reviewQueue.length === 0 ? null : (
      <View style={styles.reviewSection}>
        <SectionHeader title="לאישור" style={styles.reviewHeader} />
        {reviewQueue.map((item) => (
          <Card key={item.id} style={styles.reviewCard}>
            <Text style={styles.reviewName}>{item.name}</Text>
            {(item.meetingCount ?? 0) > 0 ? (
              <Text style={styles.reviewMeta}>{item.meetingCount} פגישות</Text>
            ) : null}
            {item.suggestedMatch ? (
              <Text style={styles.reviewHint}>הצעה: {item.suggestedMatch.name}</Text>
            ) : null}
            <View style={styles.reviewActions}>
              <Pressable
                onPress={() => void onConfirm(item.id)}
                disabled={acting === item.id}
                style={[styles.confirmBtn, acting === item.id && styles.btnDisabled]}
                accessibilityRole="button"
                accessibilityLabel={`אשר ${item.name}`}
              >
                <Text style={styles.confirmText}>אשר</Text>
              </Pressable>
              <Pressable
                onPress={() => onMerge(item)}
                disabled={acting === item.id}
                style={[styles.ignoreBtn, acting === item.id && styles.btnDisabled]}
                accessibilityRole="button"
                accessibilityLabel={`מזג את ${item.name}`}
              >
                <Text style={styles.mergeText}>מזג</Text>
              </Pressable>
              <Pressable
                onPress={() => void onIgnore(item.id)}
                disabled={acting === item.id}
                style={[styles.ignoreBtn, acting === item.id && styles.btnDisabled]}
                accessibilityRole="button"
                accessibilityLabel={`התעלם מ${item.name}`}
              >
                <Text style={styles.ignoreText}>התעלם</Text>
              </Pressable>
            </View>
          </Card>
        ))}
      </View>
    )

  const listHeader = (
    <View>
      <IdentityQueueCard />
      {reviewSection}
      {total > 0 ? <Text style={styles.count}>{total} אנשי קשר</Text> : null}
    </View>
  )

  const hasNarrowing = !!debouncedSearch || !isAllQuickFilter(activeFilters)

  return (
    <View style={styles.flex}>
      <View style={styles.searchWrap}>
        <TextInput
          style={styles.search}
          value={search}
          onChangeText={setSearch}
          placeholder="חיפוש איש קשר…"
          placeholderTextColor={colors.textMuted}
          textAlign="right"
          returnKeyType="search"
        />
        <Pressable
          onPress={() => setPanelOpen((v) => !v)}
          style={[styles.panelToggle, (panelOpen || panelActive) && styles.panelToggleActive]}
          accessibilityRole="button"
          accessibilityState={{ expanded: panelOpen }}
          accessibilityLabel="מיון וסינון"
        >
          <Text style={[styles.panelToggleText, (panelOpen || panelActive) && styles.panelToggleTextActive]}>
            מיון
          </Text>
        </Pressable>
      </View>

      <View>
        <FilterChips items={quickChips} selectedKeys={quickSelected} onSelect={onQuickSelect} scrollable />
      </View>

      {panelOpen ? (
        <View style={styles.panel}>
          <Text style={styles.panelLabel}>מיון לפי</Text>
          <View style={styles.panelRow}>
            {SORT_FIELDS.map((field) => {
              const active = sort.sortBy === field
              const direction = sort.sortDir === 'asc' ? 'סדר עולה' : 'סדר יורד'
              return (
                <Pressable
                  key={field}
                  onPress={() => setSort((s) => nextSort(s, field))}
                  style={[styles.chip, active && styles.chipActive]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={`מיון לפי ${PEOPLE_SORT_LABEL[field]}${active ? `, ${direction}` : ''}`}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {PEOPLE_SORT_LABEL[field]}
                    {active ? (sort.sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
                  </Text>
                </Pressable>
              )
            })}
          </View>

          <Text style={styles.panelLabel}>קשר אחרון</Text>
          <View style={styles.panelRow}>
            {LAST_CONTACT_PRESETS.map((preset) => {
              const active = filters.lastContactPreset === preset.value
              return (
                <Pressable
                  key={preset.value || 'any'}
                  onPress={() => setFilters((f) => ({ ...f, lastContactPreset: preset.value }))}
                  style={[styles.chip, active && styles.chipActive]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>{preset.label}</Text>
                </Pressable>
              )
            })}
          </View>

          {options.tags.length > 0 ? (
            <>
              <Text style={styles.panelLabel}>תגיות</Text>
              <FilterChips
                items={options.tags.map((tag) => ({ key: tag, label: tag }))}
                selectedKeys={filters.tags}
                onSelect={(tag) =>
                  setFilters((f) => ({
                    ...f,
                    tags: f.tags.includes(tag) ? f.tags.filter((t) => t !== tag) : [...f.tags, tag],
                  }))
                }
                scrollable
              />
            </>
          ) : null}
        </View>
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <FlatList
        ref={listRef}
        style={styles.flex}
        data={people}
        keyExtractor={(p) => p.id}
        contentContainerStyle={[styles.list, { paddingBottom: 96 + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={listHeader}
        onEndReached={() => void loadMore()}
        onEndReachedThreshold={0.5}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void load('refresh')} tintColor={colors.accent} />
        }
        ListEmptyComponent={
          loading ? (
            <View style={styles.listLoading}>
              <ActivityIndicator color={colors.accent} />
            </View>
          ) : (
            <EmptyState icon="👥" text={hasNarrowing ? 'לא נמצאו אנשי קשר' : 'אין אנשי קשר עדיין'} />
          )
        }
        ListFooterComponent={
          loadingMore ? (
            <View style={styles.footer}>
              <ActivityIndicator color={colors.accent} />
            </View>
          ) : null
        }
        renderItem={({ item }) => {
          const color = item.color ?? colors.accent
          const warmth = warmthById.get(item.id)
          const sub = [item.role, item.company].filter(Boolean).join(' · ')
          const meta = [
            item.goal ?? null,
            item.lastContact ? `קשר אחרון ${shortDateLabel(item.lastContact)}` : null,
          ].filter(Boolean).join(' · ')
          return (
            <Card
              style={styles.row}
              onPress={() => router.push(`/person/${item.id}` as Href)}
              accessibilityLabel={`איש קשר ${item.name}`}
            >
              <View style={styles.rowInner}>
                <View style={[styles.avatar, { backgroundColor: color + '22', borderColor: color + '55' }]}>
                  <Text style={[styles.avatarText, { color }]}>{item.name.charAt(0)}</Text>
                </View>
                <View style={styles.body}>
                  <View style={styles.nameRow}>
                    <Text style={styles.name} numberOfLines={1}>{item.name}</Text>
                    {warmth ? (
                      <Text style={[styles.pill, warmth === 'cooling' ? styles.pillCool : styles.pillWarm]}>
                        {warmth === 'cooling' ? 'צריך 1:1' : 'מתחמם'}
                      </Text>
                    ) : null}
                  </View>
                  {sub ? <Text style={styles.sub} numberOfLines={1}>{sub}</Text> : null}
                  {meta ? <Text style={styles.meta} numberOfLines={1}>{meta}</Text> : null}
                </View>
              </View>
            </Card>
          )
        }}
      />

      <Pressable
        style={[styles.fab, { bottom: 16 + insets.bottom }]}
        onPress={() => router.push('/person/new' as Href)}
        accessibilityRole="button"
        accessibilityLabel="איש קשר חדש"
      >
        <Text style={styles.fabPlus}>+</Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  searchWrap: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 6,
  },
  search: {
    flex: 1,
    backgroundColor: colors.surfaceHover,
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
    paddingVertical: 10,
    minHeight: 44,
    color: colors.text,
    fontSize: 15,
    writingDirection: 'rtl',
  },
  panelToggle: {
    minHeight: 44,
    minWidth: 56,
    paddingHorizontal: 12,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  panelToggleActive: { borderColor: colors.accent + '88', backgroundColor: colors.accent + '22' },
  panelToggleText: { color: colors.textNav, fontSize: 13, writingDirection: 'rtl' },
  panelToggleTextActive: { color: colors.accent, fontWeight: '600' },
  panel: { paddingBottom: 6, gap: 2 },
  panelLabel: {
    color: colors.textFaint,
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'right',
    writingDirection: 'rtl',
    paddingHorizontal: 16,
    marginTop: 4,
  },
  panelRow: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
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
  list: { paddingHorizontal: 16, paddingTop: 4, flexGrow: 1 },
  listLoading: { paddingVertical: 48, alignItems: 'center' },
  footer: { paddingVertical: 16, alignItems: 'center' },
  count: {
    color: colors.textFaint,
    fontSize: 12,
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 8,
    marginBottom: 6,
  },
  reviewSection: { marginBottom: 8 },
  reviewHeader: { paddingHorizontal: 0 },
  reviewCard: { marginBottom: 8, gap: 4 },
  reviewName: { color: colors.text, fontSize: 16, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl' },
  reviewMeta: { color: colors.textMuted, fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  reviewHint: { color: colors.info, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
  reviewActions: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  confirmBtn: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: radius.button,
    backgroundColor: colors.accent + '22',
    borderWidth: 1,
    borderColor: colors.accent,
    justifyContent: 'center',
  },
  confirmText: { color: colors.accent, fontSize: 14, fontWeight: '600', writingDirection: 'rtl' },
  ignoreBtn: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
  },
  mergeText: { color: colors.text, fontSize: 14, writingDirection: 'rtl' },
  ignoreText: { color: colors.textMuted, fontSize: 14, writingDirection: 'rtl' },
  btnDisabled: { opacity: 0.5 },
  row: { marginBottom: 8 },
  rowInner: { flexDirection: 'row-reverse', alignItems: 'center', gap: 12 },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 17, fontWeight: '700' },
  body: { flex: 1 },
  nameRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  name: { flexShrink: 1, color: colors.text, fontSize: 16, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl' },
  pill: { fontSize: 11, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, overflow: 'hidden' },
  pillCool: { color: '#facc15', backgroundColor: 'rgba(234,179,8,0.12)' },
  pillWarm: { color: colors.success, backgroundColor: 'rgba(34,197,94,0.12)' },
  sub: { color: colors.textMuted, fontSize: 13, textAlign: 'right', writingDirection: 'rtl', marginTop: 2 },
  meta: { color: colors.textFaint, fontSize: 12, textAlign: 'right', writingDirection: 'rtl', marginTop: 2 },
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
