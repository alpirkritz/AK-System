import { useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native'
import { Text, TextInput } from '../../components/Text'
import { Card } from '../../components/Card'
import { EmptyState } from '../../components/EmptyState'
import { FilterChips } from '../../components/FilterChips'
import { useBringFocusedFieldIntoView } from '../../components/KeyboardSafe'
import { useAuth } from '../../lib/auth'
import {
  createFeedSource,
  deleteFeedSource,
  fetchFeedSources,
  type FeedSource,
  type FeedSourceCategory,
} from '../../lib/data-secondary'
import { isHttpUrl } from '../../lib/secondary-format'
import {
  fetchFeedDigest,
  fetchFeedItems,
  generateFeedDigest,
  syncFeed,
  type MobileFeedDigest,
  type MobileFeedItem,
} from '../../lib/data'
import {
  FEED_CATEGORIES,
  FEED_CATEGORY_KEY,
  categoryLabel,
  formatDigestMeta,
  formatSyncResult,
  isFeedCategory,
  type FeedCategory,
  type FeedListCategory,
} from '../../lib/feed'
import { storage } from '../../lib/storage'
import { colors, radius } from '../../lib/theme'

type UpdatesView = 'feed' | 'sources'

const VIEW_CHIPS = [
  { key: 'feed', label: 'פיד' },
  { key: 'sources', label: 'מקורות' },
]

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
  return d.toLocaleDateString('he-IL', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function openUrl(url: string, onError: (message: string) => void) {
  void Linking.openURL(url).catch(() => onError('לא ניתן לפתוח את הקישור'))
}

export default function UpdatesScreen() {
  const { token } = useAuth()

  const [items, setItems] = useState<MobileFeedItem[]>([])
  const [digest, setDigest] = useState<MobileFeedDigest | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [summarizing, setSummarizing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [category, setCategory] = useState<FeedCategory>('all')
  const [categoryReady, setCategoryReady] = useState(false)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hasLoaded = useRef(false)

  // "מקורות" tab
  const [view, setView] = useState<UpdatesView>('feed')
  const [sources, setSources] = useState<FeedSource[] | null>(null)
  const [sourcesError, setSourcesError] = useState<string | null>(null)
  const [sourceName, setSourceName] = useState('')
  const [sourceUrl, setSourceUrl] = useState('')
  const [sourceCategory, setSourceCategory] = useState<FeedSourceCategory>('economics')
  const [addingSource, setAddingSource] = useState(false)
  const [deletingSourceId, setDeletingSourceId] = useState<string | null>(null)
  const [sourceMessage, setSourceMessage] = useState<{ text: string; ok: boolean } | null>(null)
  const sourcesScrollRef = useRef<ScrollView>(null)
  useBringFocusedFieldIntoView(sourcesScrollRef)

  const loadSources = useCallback(async () => {
    if (!token) return
    setSourcesError(null)
    try {
      setSources(await fetchFeedSources(token))
    } catch (err) {
      setSourcesError(err instanceof Error ? err.message : 'טעינת המקורות נכשלה')
    }
  }, [token])

  useEffect(() => {
    if (view === 'sources') void loadSources()
  }, [view, loadSources])

  const onAddSource = async () => {
    const name = sourceName.trim()
    const url = sourceUrl.trim()
    if (!token || !name || !url || addingSource) return
    if (!isHttpUrl(url)) {
      setSourceMessage({ text: 'שגיאה: הכתובת צריכה להתחיל ב-http:// או https://', ok: false })
      return
    }
    setAddingSource(true)
    setSourceMessage(null)
    try {
      await createFeedSource(token, { name, url, category: sourceCategory })
      setSourceName('')
      setSourceUrl('')
      setSourceCategory('economics')
      setSourceMessage({ text: 'המקור נוסף. הרץ "סנכרן מקורות" בטאב פיד כדי למשוך כתבות.', ok: true })
      await loadSources()
    } catch (err) {
      setSourceMessage({ text: `שגיאה: ${err instanceof Error ? err.message : 'ההוספה נכשלה'}`, ok: false })
    } finally {
      setAddingSource(false)
    }
  }

  const onDeleteSource = (src: FeedSource) => {
    Alert.alert('מחק מקור', `למחוק את ${src.name}?`, [
      { text: 'ביטול', style: 'cancel' },
      {
        text: 'מחק',
        style: 'destructive',
        onPress: async () => {
          if (!token) return
          setDeletingSourceId(src.id)
          try {
            await deleteFeedSource(token, src.id)
            setSources((rows) => (rows ? rows.filter((r) => r.id !== src.id) : rows))
            void load('silent')
          } catch (err) {
            setSourceMessage({ text: `שגיאה: ${err instanceof Error ? err.message : 'המחיקה נכשלה'}`, ok: false })
          } finally {
            setDeletingSourceId(null)
          }
        },
      },
    ])
  }

  const sourceCategoryChips = useMemo(
    () => FEED_CATEGORIES.filter((c) => c.id !== 'all').map((c) => ({ key: c.id, label: c.label })),
    [],
  )

  const showNotice = (message: string) => {
    setNotice(message)
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice(null), 4000)
  }

  useEffect(() => {
    return () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current)
    }
  }, [])

  useEffect(() => {
    void storage.getItem(FEED_CATEGORY_KEY).then((saved) => {
      if (isFeedCategory(saved)) setCategory(saved)
      setCategoryReady(true)
    })
  }, [])

  const listCategory: FeedListCategory | undefined = category === 'all' ? undefined : category

  const load = useCallback(
    async (mode: 'initial' | 'refresh' | 'silent' = 'initial') => {
      if (!token) return
      if (mode === 'refresh') setRefreshing(true)
      else if (mode === 'initial') setLoading(true)
      setError(null)
      try {
        const [nextItems, nextDigest] = await Promise.all([
          fetchFeedItems(token, { category: listCategory, limit: 80 }),
          fetchFeedDigest(token, category),
        ])
        setItems(nextItems)
        setDigest(nextDigest)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'טעינה נכשלה')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [token, category, listCategory],
  )

  useEffect(() => {
    if (!categoryReady) return
    const mode = hasLoaded.current ? 'silent' : 'initial'
    hasLoaded.current = true
    void load(mode)
  }, [load, categoryReady])

  // Refetch quietly on every focus too (e.g. a sync run from elsewhere).
  useFocusEffect(
    useCallback(() => {
      if (!token || !hasLoaded.current) return
      void load('silent')
    }, [token, load]),
  )

  const setCategoryAndSave = (key: string) => {
    if (!isFeedCategory(key)) return
    setCategory(key)
    void storage.setItem(FEED_CATEGORY_KEY, key)
  }

  const onSync = async () => {
    if (!token || syncing) return
    setSyncing(true)
    setError(null)
    setNotice(null)
    try {
      const result = await syncFeed(token)
      showNotice(formatSyncResult(result))
      await load('silent')
    } catch {
      setError('לא הצלחנו לסנכרן. בדוק את החיבור ונסה שוב.')
    } finally {
      setSyncing(false)
    }
  }

  const onDigest = async () => {
    if (!token || summarizing || items.length === 0) return
    setSummarizing(true)
    setError(null)
    setNotice(null)
    try {
      setDigest(await generateFeedDigest(token, category))
      showNotice('התמצית מוכנה')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'לא הצלחתי ליצור תמצית. נסה שוב.')
    } finally {
      setSummarizing(false)
    }
  }

  const filterChips = useMemo(
    () => FEED_CATEGORIES.map((c) => ({ key: c.id, label: c.label })),
    [],
  )

  const digestHint = items.length === 0
    ? 'אין עדכונים לסכם. סנכרן מקורות קודם.'
    : 'לחץ על תמצית הפיד כדי לקבל סיכום ומה שכדאי לשים לב אליו.'

  const header = (
    <Card style={styles.digestCard}>
      <Text style={styles.digestTitle}>תמצית</Text>
      {digest ? (
        <Text style={styles.digestMeta}>{formatDigestMeta(digest, fmtDate)}</Text>
      ) : (
        <Text style={styles.digestMeta}>{digestHint}</Text>
      )}
      {summarizing ? (
        <Text style={[styles.digestBody, styles.digestLoading]}>קורא את כל העדכונים ומסכם…</Text>
      ) : null}
      {digest ? (
        <View style={[styles.digestBodyWrap, summarizing && styles.digestDimmed]}>
          <Text style={styles.digestSection}>TLDR</Text>
          <Text style={styles.digestBody}>{digest.tldr}</Text>
          {digest.watch.length > 0 ? (
            <View style={styles.watchWrap}>
              <Text style={styles.digestSection}>שים לב</Text>
              {digest.watch.map((row) => (
                <Pressable
                  key={row.link}
                  onPress={() => openUrl(row.link, setError)}
                  accessibilityRole="link"
                  accessibilityLabel={row.title}
                  style={({ pressed }) => [styles.watchRow, pressed && styles.pressed]}
                >
                  <Text style={styles.watchTitle}>{row.title}</Text>
                  <Text style={styles.watchWhy}>{row.why}</Text>
                  {row.sourceName ? (
                    <Text style={styles.watchSource}>{row.sourceName}</Text>
                  ) : null}
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </Card>
  )

  if (loading || !categoryReady) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} size="large" />
      </View>
    )
  }

  if (view === 'sources') {
    const canAdd = !!sourceName.trim() && !!sourceUrl.trim() && !addingSource
    return (
      <View style={styles.flex}>
        <FilterChips items={VIEW_CHIPS} selectedKey={view} onSelect={(k) => setView(k as UpdatesView)} />
        <ScrollView
          ref={sourcesScrollRef}
          style={styles.flex}
          contentContainerStyle={styles.sourcesContent}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={styles.sourcesIntro}>
            הוסף או הסר מקורות RSS. חשבונות X מרשימת המעקב של מיכה מופיעים כאן אוטומטית. אחרי זה הרץ "סנכרן מקורות" בטאב
            פיד כדי למשוך פוסטים.
          </Text>

          <Card style={styles.sourcesCard}>
            <Text style={styles.sourcesHeading}>מקורות קיימים{sources ? ` (${sources.length})` : ''}</Text>
            {sourcesError ? (
              <Pressable onPress={() => void loadSources()} style={styles.sourceRetry} accessibilityRole="button">
                <Text style={styles.sourceError}>{sourcesError} · נסה שוב</Text>
              </Pressable>
            ) : sources === null ? (
              <ActivityIndicator color={colors.accent} />
            ) : sources.length === 0 ? (
              <Text style={styles.sourcesEmpty}>אין מקורות. הוסף מקור בטופס.</Text>
            ) : (
              sources.map((src) => (
                <View key={src.id} style={styles.sourceRow}>
                  <View style={styles.sourceBody}>
                    <Text style={styles.sourceName}>{src.name}</Text>
                    <Text style={styles.sourceUrl} numberOfLines={1}>{src.url}</Text>
                    <View style={styles.sourcePill}>
                      <Text style={styles.sourcePillText}>{categoryLabel(src.category)}</Text>
                    </View>
                  </View>
                  <Pressable
                    onPress={() => onDeleteSource(src)}
                    disabled={deletingSourceId === src.id}
                    style={[styles.sourceDelete, deletingSourceId === src.id && styles.actionDisabled]}
                    accessibilityRole="button"
                    accessibilityLabel={`מחק מקור ${src.name}`}
                  >
                    <Text style={styles.sourceDeleteText}>מחק</Text>
                  </Pressable>
                </View>
              ))
            )}
          </Card>

          <Card style={styles.sourcesCard}>
            <Text style={styles.sourcesTitle}>הוסף מקור</Text>
            <Text style={styles.sourceLabel}>שם (תצוגה)</Text>
            <TextInput
              value={sourceName}
              onChangeText={setSourceName}
              placeholder="למשל: TheMarker"
              placeholderTextColor={colors.textFaint}
              style={styles.sourceInput}
              textAlign="right"
              maxLength={200}
              accessibilityLabel="שם המקור"
            />
            <Text style={styles.sourceLabel}>כתובת RSS</Text>
            <TextInput
              value={sourceUrl}
              onChangeText={setSourceUrl}
              placeholder="https://..."
              placeholderTextColor={colors.textFaint}
              style={[styles.sourceInput, styles.sourceInputLtr]}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              accessibilityLabel="כתובת RSS"
            />
            <Text style={styles.sourceLabel}>קטגוריה</Text>
            <View style={styles.sourceChips}>
              <FilterChips
                items={sourceCategoryChips}
                selectedKey={sourceCategory}
                onSelect={(k) => setSourceCategory(k as FeedSourceCategory)}
              />
            </View>
            <Pressable
              onPress={() => void onAddSource()}
              disabled={!canAdd}
              style={[styles.actionBtn, styles.actionPrimary, styles.sourceAdd, !canAdd && styles.actionDisabled]}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canAdd, busy: addingSource }}
            >
              <Text style={styles.actionPrimaryText}>{addingSource ? 'מוסיף...' : 'הוסף מקור'}</Text>
            </Pressable>
            {sourceMessage ? (
              <Text style={sourceMessage.ok ? styles.sourceOk : styles.sourceError}>{sourceMessage.text}</Text>
            ) : null}
          </Card>
        </ScrollView>
      </View>
    )
  }

  return (
    <View style={styles.flex}>
      <FilterChips items={VIEW_CHIPS} selectedKey={view} onSelect={(k) => setView(k as UpdatesView)} />
      <View style={styles.actions}>
        <Pressable
          onPress={() => void onSync()}
          disabled={syncing}
          accessibilityRole="button"
          accessibilityLabel="סנכרן מקורות"
          accessibilityState={{ disabled: syncing, busy: syncing }}
          style={[styles.actionBtn, styles.actionPrimary, syncing && styles.actionDisabled]}
        >
          <Text style={styles.actionPrimaryText}>{syncing ? 'מסנכרן…' : 'סנכרן מקורות'}</Text>
        </Pressable>
        <Pressable
          onPress={() => void onDigest()}
          disabled={summarizing || items.length === 0}
          accessibilityRole="button"
          accessibilityLabel="תמצית הפיד"
          accessibilityState={{ disabled: summarizing || items.length === 0, busy: summarizing }}
          style={[
            styles.actionBtn,
            styles.actionGhost,
            (summarizing || items.length === 0) && styles.actionDisabled,
          ]}
        >
          <Text style={styles.actionGhostText}>
            {summarizing ? 'קורא את כל העדכונים…' : 'תמצית הפיד'}
          </Text>
        </Pressable>
      </View>

      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}

      <FilterChips
        items={filterChips}
        selectedKey={category}
        onSelect={setCategoryAndSave}
      />

      <FlatList
        style={styles.flex}
        data={items}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        ListHeaderComponent={header}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void load('refresh')}
            tintColor={colors.accent}
          />
        }
        ListEmptyComponent={
          <EmptyState
            icon="📰"
            text="אין פריטים בקטגוריה זו"
            hint="לחץ על סנכרן מקורות כדי למשוך עדכונים"
          />
        }
        renderItem={({ item }) => (
          <Pressable
            onPress={() => item.link && openUrl(item.link, setError)}
            disabled={!item.link}
            accessibilityRole="link"
            accessibilityLabel={item.title}
            style={({ pressed }) => [pressed && styles.pressed]}
          >
            <Card style={styles.card}>
              <Text style={styles.title} numberOfLines={2}>
                {item.title}
              </Text>
              {item.summary ? (
                <Text style={styles.summary} numberOfLines={3}>
                  {item.summary}
                </Text>
              ) : null}
              <View style={styles.metaRow}>
                {item.category ? (
                  <Text style={styles.category}>{categoryLabel(item.category)}</Text>
                ) : null}
                {item.sourceName ? <Text style={styles.meta}>{item.sourceName}</Text> : null}
                {item.publishedAt ? (
                  <Text style={styles.meta}>{fmtDate(item.publishedAt)}</Text>
                ) : null}
              </View>
            </Card>
          </Pressable>
        )}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  list: { flexGrow: 1, padding: 16, paddingTop: 8, gap: 10, paddingBottom: 32 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  actions: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 4,
  },
  actionBtn: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  actionPrimary: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  actionGhost: {
    backgroundColor: 'transparent',
    borderColor: colors.accent + '66',
  },
  actionDisabled: { opacity: 0.45 },
  actionPrimaryText: { color: colors.bg, fontSize: 14, fontWeight: '700', writingDirection: 'rtl' },
  actionGhostText: { color: colors.accent, fontSize: 14, fontWeight: '600', writingDirection: 'rtl' },
  notice: {
    color: colors.success,
    textAlign: 'center',
    writingDirection: 'rtl',
    paddingHorizontal: 16,
    paddingTop: 8,
    fontSize: 13,
  },
  error: {
    color: colors.error,
    textAlign: 'center',
    writingDirection: 'rtl',
    paddingHorizontal: 16,
    paddingTop: 8,
    fontSize: 13,
  },
  digestCard: { marginBottom: 12 },
  digestTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  digestMeta: {
    color: colors.textMuted,
    fontSize: 11,
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 4,
  },
  digestBodyWrap: { marginTop: 12, gap: 8 },
  digestLoading: { marginTop: 12, color: colors.textMuted },
  digestDimmed: { opacity: 0.55 },
  digestSection: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  digestBody: {
    color: colors.text,
    fontSize: 14,
    lineHeight: 22,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  watchWrap: { gap: 8, marginTop: 4 },
  watchRow: {
    backgroundColor: colors.surface,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 4,
  },
  watchTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  watchWhy: {
    color: colors.textMuted,
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  watchSource: {
    color: colors.textMuted,
    fontSize: 11,
    textAlign: 'right',
    writingDirection: 'rtl',
    opacity: 0.8,
  },
  card: { marginBottom: 10 },
  title: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  summary: {
    color: colors.textMuted,
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 8,
  },
  metaRow: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 8,
    alignItems: 'center',
  },
  category: {
    color: colors.accent,
    fontSize: 12,
    writingDirection: 'rtl',
  },
  meta: { color: colors.textMuted, fontSize: 12, writingDirection: 'rtl' },
  pressed: { opacity: 0.75 },
  sourcesContent: { padding: 16, paddingTop: 8, paddingBottom: 40, gap: 12 },
  sourcesIntro: { color: colors.textFaint, fontSize: 13, lineHeight: 19, textAlign: 'right', writingDirection: 'rtl' },
  sourcesCard: { gap: 8 },
  sourcesHeading: { color: colors.textFaint, fontSize: 12, fontWeight: '700', textAlign: 'right', writingDirection: 'rtl' },
  sourcesTitle: { color: colors.text, fontSize: 15, fontWeight: '700', textAlign: 'right', writingDirection: 'rtl' },
  sourcesEmpty: { color: colors.textMuted, fontSize: 13, textAlign: 'center', writingDirection: 'rtl', paddingVertical: 16 },
  sourceRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  sourceBody: { flex: 1, gap: 4, alignItems: 'flex-end' },
  sourceName: { color: colors.text, fontSize: 14, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl' },
  sourceUrl: { color: colors.textNav, fontSize: 12, alignSelf: 'stretch', textAlign: 'right' },
  sourcePill: {
    backgroundColor: colors.accent + '22',
    borderColor: colors.accent + '44',
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 1,
  },
  sourcePillText: { color: colors.accent, fontSize: 11, writingDirection: 'rtl' },
  sourceDelete: {
    minHeight: 44,
    minWidth: 56,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: radius.button,
    borderWidth: 1,
    backgroundColor: colors.danger,
    borderColor: colors.dangerBorder,
  },
  sourceDeleteText: { color: colors.dangerText, fontSize: 13, fontWeight: '600' },
  sourceRetry: { minHeight: 44, justifyContent: 'center' },
  sourceLabel: { color: colors.textFaint, fontSize: 12, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl', marginTop: 4 },
  sourceInput: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    color: colors.text,
    fontSize: 15,
    minHeight: 44,
    paddingHorizontal: 12,
    writingDirection: 'rtl',
  },
  sourceInputLtr: { writingDirection: 'ltr', textAlign: 'left' },
  // FilterChips pads itself by 16; pull it back to the card's edge.
  sourceChips: { marginHorizontal: -16 },
  sourceAdd: { marginTop: 4, borderRadius: radius.button },
  sourceOk: { color: colors.success, fontSize: 13, lineHeight: 19, textAlign: 'right', writingDirection: 'rtl' },
  sourceError: { color: colors.error, fontSize: 13, lineHeight: 19, textAlign: 'right', writingDirection: 'rtl' },
})
