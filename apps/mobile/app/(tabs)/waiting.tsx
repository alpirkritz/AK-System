import { useFocusEffect } from 'expo-router'
import { useCallback, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native'
import { Text } from '../../components/Text'
import { Card } from '../../components/Card'
import { CommitmentTaskSheet } from '../../components/CommitmentTaskSheet'
import { FilterChips } from '../../components/FilterChips'
import { WaitingListView, withoutItem } from '../../components/WaitingList'
import { useAuth } from '../../lib/auth'
import { fetchWaiting, type MobileWaitingBuckets } from '../../lib/data'
import { linkCommitmentTask } from '../../lib/data-secondary'
import { colors, radius } from '../../lib/theme'
import { flattenWaiting, groupByPerson, type WaitingView } from '../../lib/waiting'

const VIEWS = [
  { key: 'today', label: 'היום' },
  { key: 'person', label: 'לפי אדם' },
  { key: 'time', label: 'לפי זמן' },
]

export default function WaitingScreen() {
  const { token } = useAuth()
  const [buckets, setBuckets] = useState<MobileWaitingBuckets | null>(null)
  const [view, setView] = useState<WaitingView>('today')
  const [personId, setPersonId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** The commitment open in the "edit as task" sheet. */
  const [editingId, setEditingId] = useState<string | null>(null)
  const hasLoadedOnce = useRef(false)

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token) return
      mode === 'refresh' ? setRefreshing(true) : setLoading(true)
      setError(null)
      try {
        setBuckets(await fetchWaiting(token))
        hasLoadedOnce.current = true
      } catch (err) {
        setError(err instanceof Error ? err.message : 'טעינה נכשלה')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [token],
  )

  useFocusEffect(
    useCallback(() => {
      void load(hasLoadedOnce.current ? 'refresh' : 'initial')
    }, [load]),
  )

  const all = useMemo(() => (buckets ? flattenWaiting(buckets) : []), [buckets])
  const people = useMemo(() => groupByPerson(all), [all])
  const shown = useMemo<MobileWaitingBuckets | null>(() => {
    if (!buckets) return null
    if (!personId) return buckets
    const only = (l: MobileWaitingBuckets['overdue']) => l.filter((i) => i.personId === personId)
    return {
      overdue: only(buckets.overdue), today: only(buckets.today), thisWeek: only(buckets.thisWeek),
      later: only(buckets.later), noDate: only(buckets.noDate),
    }
  }, [buckets, personId])

  const personChips = useMemo(
    () => [{ key: 'all', label: 'כולם' }, ...people.map((p) => ({ key: p.personId, label: p.personName }))],
    [people],
  )

  return (
    <View style={styles.flex}>
      <View style={styles.chips}>
        <View style={styles.top}>
          <View style={styles.viewChips}>
            <FilterChips items={VIEWS} selectedKey={view} onSelect={(k) => setView(k as WaitingView)} />
          </View>
          {all.length > 0 ? (
            <View style={styles.countPill} accessibilityLabel={`${all.length} פריטים שחייבים לי`}>
              <Text style={styles.countText}>{all.length}</Text>
            </View>
          ) : null}
        </View>
        {people.length > 1 ? (
          <FilterChips
            scrollable
            items={personChips}
            selectedKey={personId ?? 'all'}
            onSelect={(k) => setPersonId(k === 'all' || k === personId ? null : k)}
          />
        ) : null}
      </View>
      {loading ? (
        <ActivityIndicator color={colors.accent} style={styles.loader} />
      ) : error ? (
        <View>
          <Text style={styles.error}>{error}</Text>
          <Pressable onPress={() => void load()} style={styles.retry} accessibilityRole="button">
            <Text style={styles.retryText}>נסה שוב</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => load('refresh')} tintColor={colors.accent} />
          }
        >
          {!shown || all.length === 0 ? (
            <Card>
              <Text style={styles.empty}>
                אף אחד לא חייב לך משהו כרגע. משימות שמשויכות לאחרים, והתחייבויות שלהם, יופיעו כאן.
              </Text>
            </Card>
          ) : (
            <Card>
              <WaitingListView
                buckets={shown}
                view={view}
                onDone={(item) => setBuckets((b) => (b ? withoutItem(b, item) : b))}
                onOpenCommitment={setEditingId}
              />
            </Card>
          )}
        </ScrollView>
      )}

      <CommitmentTaskSheet
        commitmentId={editingId}
        title="פתח כמשימה"
        saveLabel="צור משימה"
        linkErrorPrefix="המשימה נוצרה אבל לא קושרה להתחייבות"
        onClose={() => setEditingId(null)}
        link={async (commitmentId, taskId) => {
          if (!token) throw new Error('לא מחובר')
          await linkCommitmentTask(token, commitmentId, taskId)
        }}
        onDone={() => {
          setEditingId(null)
          // The row is now a task: reload so it opens the task form from here on.
          void load('refresh')
        }}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  chips: { paddingTop: 8 },
  top: { flexDirection: 'row-reverse', alignItems: 'center', paddingStart: 16 },
  viewChips: { flex: 1 },
  countPill: {
    minWidth: 28,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.pill,
    alignItems: 'center',
  },
  countText: { color: colors.text, fontSize: 12, fontWeight: '600' },
  loader: { marginTop: 32 },
  error: { color: colors.error, textAlign: 'center', marginTop: 32, writingDirection: 'rtl' },
  retry: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  retryText: { color: colors.accent, fontSize: 13, fontWeight: '600' },
  list: { padding: 12, gap: 10 },
  empty: { color: colors.textMuted, fontSize: 14, lineHeight: 21, textAlign: 'right', writingDirection: 'rtl' },
})
