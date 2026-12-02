import { useCallback, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from 'react-native'
import { Text, TextInput } from '../../components/Text'
import { useFocusEffect, useRouter, type Href } from 'expo-router'
import { ColorSwatches } from '../../components/ColorSwatches'
import { EmptyState } from '../../components/EmptyState'
import { useAuth } from '../../lib/auth'
import { fetchTasks } from '../../lib/data'
import {
  createProjectFull,
  fetchMeetingProjectRefs,
  fetchProjectsFull,
  type MobileProjectFull,
} from '../../lib/data-people'
import { DEFAULT_PROJECT_COLOR, PROJECT_COLORS, countByProject } from '../../lib/people-helpers'
import { colors, radius } from '../../lib/theme'

type Counts = { meetings: Map<string, number>; tasks: Map<string, number> }
const NO_COUNTS: Counts = { meetings: new Map(), tasks: new Map() }

export default function ProjectsScreen() {
  const { token } = useAuth()
  const router = useRouter()
  const [projects, setProjects] = useState<MobileProjectFull[]>([])
  const [counts, setCounts] = useState<Counts>(NO_COUNTS)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [newColor, setNewColor] = useState<string>(DEFAULT_PROJECT_COLOR)
  const [creating, setCreating] = useState(false)
  const hasLoadedOnce = useRef(false)

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token) return
      mode === 'refresh' ? setRefreshing(true) : setLoading(true)
      setError(null)
      try {
        // The grid shows as soon as the projects arrive; the counts follow, like on the web.
        setProjects(await fetchProjectsFull(token))
        hasLoadedOnce.current = true
        setLoading(false)
        const [meetings, tasks] = await Promise.all([
          fetchMeetingProjectRefs(token).catch(() => null),
          fetchTasks(token).catch(() => null),
        ])
        setCounts((prev) => ({
          meetings: meetings ? countByProject(meetings) : prev.meetings,
          tasks: tasks ? countByProject(tasks) : prev.tasks,
        }))
      } catch (err) {
        setError(err instanceof Error ? err.message : 'טעינת הפרויקטים נכשלה')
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

  const onCreate = async () => {
    if (!token || creating) return
    const trimmed = newName.trim()
    if (!trimmed) return
    setCreating(true)
    setError(null)
    try {
      const project = await createProjectFull(token, { name: trimmed, color: newColor })
      setNewName('')
      setNewColor(DEFAULT_PROJECT_COLOR)
      router.push(`/project/${project.id}` as Href)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'יצירה נכשלה')
    } finally {
      setCreating(false)
    }
  }

  // An odd count leaves a hole in the last row; a spacer keeps the last card half-width.
  const cells = useMemo<(MobileProjectFull | null)[]>(
    () => (projects.length % 2 === 1 ? [...projects, null] : projects),
    [projects],
  )

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    )
  }

  const canCreate = !creating && newName.trim().length > 0

  return (
    <View style={styles.flex}>
      <View style={styles.createRow}>
        <TextInput
          value={newName}
          onChangeText={setNewName}
          placeholder="שם פרויקט חדש…"
          placeholderTextColor={colors.textMuted}
          style={styles.createInput}
          textAlign="right"
          returnKeyType="done"
          onSubmitEditing={() => void onCreate()}
        />
        <Pressable
          onPress={() => void onCreate()}
          disabled={!canCreate}
          style={[styles.createBtn, !canCreate && styles.createBtnDisabled]}
          accessibilityRole="button"
          accessibilityLabel="פרויקט חדש"
        >
          <Text style={styles.createBtnText}>{creating ? '…' : '+'}</Text>
        </Pressable>
      </View>
      {newName.trim() ? (
        <View style={styles.colorRow}>
          <Text style={styles.colorLabel}>צבע</Text>
          <ColorSwatches colors={PROJECT_COLORS} value={newColor} onChange={setNewColor} />
        </View>
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <FlatList
        style={styles.flex}
        data={cells}
        numColumns={2}
        keyExtractor={(p, index) => p?.id ?? `spacer-${index}`}
        contentContainerStyle={styles.list}
        columnWrapperStyle={styles.gridRow}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void load('refresh')} tintColor={colors.accent} />
        }
        ListEmptyComponent={<EmptyState icon="📁" text="אין פרויקטים עדיין" />}
        renderItem={({ item }) => {
          if (!item) return <View style={styles.cell} />
          const color = item.color ?? DEFAULT_PROJECT_COLOR
          const meetingCount = counts.meetings.get(item.id) ?? 0
          const taskCount = counts.tasks.get(item.id) ?? 0
          return (
            <Pressable
              onPress={() => router.push(`/project/${item.id}` as Href)}
              style={({ pressed }) => [styles.cell, styles.card, pressed && styles.cardPressed]}
              accessibilityRole="button"
              accessibilityLabel={`פרויקט ${item.name}, ${meetingCount} פגישות, ${taskCount} משימות`}
            >
              <View style={styles.cardHead}>
                <View style={[styles.icon, { backgroundColor: color + '22' }]}>
                  <View style={[styles.dot, { backgroundColor: color }]} />
                </View>
                <View style={styles.cardBody}>
                  <Text style={styles.name} numberOfLines={2}>{item.name}</Text>
                  {item.worldName ? (
                    <Text style={styles.world} numberOfLines={1}>{item.worldName}</Text>
                  ) : null}
                </View>
              </View>
              <View style={styles.cardFoot}>
                <Text style={[styles.count, meetingCount > 0 && styles.countOn]}>◈ {meetingCount} פגישות</Text>
                <Text style={[styles.count, taskCount > 0 && styles.countOn]}>◻ {taskCount} משימות</Text>
              </View>
            </Pressable>
          )
        }}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  createRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  createInput: {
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
  createBtn: {
    width: 44,
    height: 44,
    borderRadius: radius.button,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  createBtnDisabled: { opacity: 0.45 },
  createBtnText: { color: colors.bg, fontSize: 24, fontWeight: '400', lineHeight: 28 },
  colorRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  colorLabel: { color: colors.textFaint, fontSize: 13, writingDirection: 'rtl' },
  list: { paddingHorizontal: 16, paddingBottom: 24, flexGrow: 1, gap: 8 },
  gridRow: { flexDirection: 'row-reverse', gap: 8 },
  cell: { flex: 1, minWidth: 0 },
  card: {
    backgroundColor: colors.surfaceCard,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 8,
    minHeight: 104,
  },
  cardPressed: { opacity: 0.75 },
  cardHead: { flexDirection: 'row-reverse', alignItems: 'center', gap: 10 },
  icon: { width: 36, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 12, height: 12, borderRadius: 6 },
  cardBody: { flex: 1, minWidth: 0 },
  name: { color: colors.text, fontSize: 14, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl' },
  world: { color: colors.textFaint, fontSize: 11, textAlign: 'right', writingDirection: 'rtl', marginTop: 2 },
  cardFoot: {
    marginTop: 'auto',
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.navDivider,
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    columnGap: 10,
    rowGap: 2,
  },
  count: { color: colors.textFaint, fontSize: 11, writingDirection: 'rtl', fontVariant: ['tabular-nums'] },
  countOn: { color: colors.textMuted },
  error: { color: colors.error, textAlign: 'center', padding: 8, writingDirection: 'rtl' },
})
