import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Linking,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from 'react-native'
import { Text, TextInput } from '../../components/Text'
import { useFocusEffect, useRouter, type Href } from 'expo-router'
import { CommitmentContextToggle } from '../../components/CommitmentContextToggle'
import { CommitmentTaskSheet } from '../../components/CommitmentTaskSheet'
import { FilterChips } from '../../components/FilterChips'
import { useBringFocusedFieldIntoView } from '../../components/KeyboardSafe'
import { useAuth } from '../../lib/auth'
import { dismissCommitment, fetchPeople, type MobilePerson } from '../../lib/data'
import {
  acceptCommitmentDirect,
  acceptCommitmentWithTask,
  fetchProposedCommitmentsFull,
  linkUnknownContact,
  saveUnknownContact,
  type ProposedCommitment,
} from '../../lib/data-secondary'
import {
  commitmentSourceLabel,
  phoneFromJid,
  resolveSourceLink,
  senderLabel,
  sourceLinkLabel,
} from '../../lib/secondary-format'
import { colors, radius } from '../../lib/theme'

type OwnerFilter = 'all' | 'me' | 'them'

function dueLabel(iso: string | null): string {
  if (!iso) return ''
  const [, m, d] = iso.split('-')
  return `עד ${Number(d)}.${Number(m)}`
}

/** When the conversation happened, not when the scan ran. */
function sourceTimeLabel(ms: number): string {
  const minutes = Math.round((Date.now() - ms) / 60_000)
  if (minutes < 1) return 'עכשיו'
  if (minutes < 60) return `לפני ${minutes} דק׳`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `לפני ${hours} שע׳`
  const d = new Date(ms)
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return hours < 48 ? `אתמול ${time}` : `${d.getDate()}.${d.getMonth() + 1} ${time}`
}

export default function CommitmentsScreen() {
  const { token } = useAuth()
  const router = useRouter()
  const [owner, setOwner] = useState<OwnerFilter>('all')
  const [items, setItems] = useState<ProposedCommitment[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [lastAccepted, setLastAccepted] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  // Linking an unknown sender to an existing contact.
  const [linkingId, setLinkingId] = useState<string | null>(null)
  const [personQuery, setPersonQuery] = useState('')
  const [contacts, setContacts] = useState<MobilePerson[] | null>(null)
  const [contactError, setContactError] = useState<string | null>(null)
  const hasLoadedOnce = useRef(false)
  const listRef = useRef<FlatList<ProposedCommitment>>(null)
  useBringFocusedFieldIntoView(listRef)

  const chips = useMemo(
    () => [
      { key: 'all', label: 'הכול' },
      { key: 'me', label: 'שלי' },
      { key: 'them', label: 'שלהם' },
    ],
    [],
  )

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token) return
      mode === 'refresh' ? setRefreshing(true) : setLoading(true)
      setError(null)
      try {
        setItems(await fetchProposedCommitmentsFull(token, owner))
        hasLoadedOnce.current = true
      } catch (err) {
        setError(err instanceof Error ? err.message : 'טעינה נכשלה')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [token, owner],
  )

  // Initial load, and reload whenever the owner filter changes.
  useEffect(() => {
    void load()
  }, [load])

  // Refetch on every focus — accepting/dismissing here or creating a
  // commitment elsewhere must not leave a stale list after navigating back.
  useFocusEffect(
    useCallback(() => {
      if (!token || !hasLoadedOnce.current) return
      void load('refresh')
    }, [token, load]),
  )

  const act = async (id: string, action: 'accept' | 'dismiss') => {
    if (!token) return
    setBusyId(id)
    try {
      if (action === 'accept') {
        const res = await acceptCommitmentDirect(token, id)
        setLastAccepted(res.notionSynced ? 'נוצרה משימה ונשלחה לנושן' : 'נוצרה משימה')
      } else {
        await dismissCommitment(token, id)
      }
      setItems((prev) => prev.filter((c) => c.id !== id))
    } catch (err) {
      Alert.alert('שגיאה', err instanceof Error ? err.message : 'הפעולה נכשלה')
    } finally {
      setBusyId(null)
    }
  }

  const saveContact = async (id: string) => {
    if (!token) return
    setBusyId(id)
    setContactError(null)
    try {
      await saveUnknownContact(token, id)
      await load('refresh')
    } catch (err) {
      Alert.alert('שגיאה', err instanceof Error ? err.message : 'השמירה נכשלה')
    } finally {
      setBusyId(null)
    }
  }

  const toggleLinking = (id: string) => {
    setPersonQuery('')
    setContactError(null)
    if (linkingId === id) {
      setLinkingId(null)
      return
    }
    setLinkingId(id)
    if (contacts === null && token) {
      fetchPeople(token)
        .then((rows) => setContacts(rows ?? []))
        .catch(() => setContactError('לא הצלחנו לטעון את אנשי הקשר'))
    }
  }

  const linkContact = async (id: string, personId: string) => {
    if (!token) return
    setBusyId(id)
    setContactError(null)
    try {
      await linkUnknownContact(token, id, personId)
      setLinkingId(null)
      setPersonQuery('')
      await load('refresh')
    } catch (err) {
      setContactError(err instanceof Error ? err.message : 'השיוך נכשל')
    } finally {
      setBusyId(null)
    }
  }

  const openSource = (c: ProposedCommitment) => {
    const link = resolveSourceLink(c.sourceUrl)
    if (!link) return
    if (link.kind === 'route') router.push(link.href as Href)
    else void Linking.openURL(link.url).catch(() => Alert.alert('שגיאה', 'לא ניתן לפתוח את הקישור'))
  }

  const query = personQuery.trim()
  const contactMatches = (contacts ?? []).filter((p) => !query || p.name.includes(query)).slice(0, 8)

  return (
    <View style={styles.flex}>
      <View style={styles.top}>
        <View style={styles.chipsWrap}>
          <FilterChips items={chips} selectedKey={owner} onSelect={(k) => setOwner(k as OwnerFilter)} />
        </View>
        {items.length > 0 ? (
          <View style={styles.countPill} accessibilityLabel={`${items.length} התחייבויות לאישור`}>
            <Text style={styles.countText}>{items.length}</Text>
          </View>
        ) : null}
      </View>

      {lastAccepted ? (
        <View style={styles.notice} accessibilityRole="summary">
          <Text style={styles.noticeText}>{lastAccepted} · </Text>
          <Pressable onPress={() => router.push('/tasks' as Href)} hitSlop={10} style={styles.noticeLink} accessibilityRole="link">
            <Text style={styles.noticeLinkText}>למשימות</Text>
          </Pressable>
        </View>
      ) : null}

      {loading ? (
        <ActivityIndicator color={colors.accent} style={styles.loader} />
      ) : error ? (
        <View>
          <Text style={styles.error}>{error}</Text>
          <Pressable onPress={() => void load()} style={styles.retry} accessibilityRole="button">
            <Text style={styles.linkText}>נסה שוב</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          ref={listRef}
          data={items}
          keyExtractor={(c) => c.id}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => load('refresh')} tintColor={colors.accent} />
          }
          ListEmptyComponent={
            <View style={styles.card}>
              <Text style={styles.empty}>
                אין התחייבויות ממתינות. הן מגיעות מסיכומי פגישות, מוואטסאפ פרטי, מקבוצות וואטסאפ במעקב, מאימייל ומהקלטות.
              </Text>
            </View>
          }
          renderItem={({ item: c }) => {
            const unknown = !c.personId
            const busy = busyId === c.id
            const unknownDetail = unknown
              ? [senderLabel(c.senderName), phoneFromJid(c.senderJid)].filter(Boolean).join(' · ')
              : ''
            const hasLink = resolveSourceLink(c.sourceUrl) != null
            return (
              <View style={styles.card}>
                <View style={styles.headRow}>
                  <View style={[styles.avatar, { backgroundColor: c.personColor ?? '#e8c547' }]}>
                    <Text style={styles.avatarText}>{(c.personName ?? '?').slice(0, 1)}</Text>
                  </View>
                  <View style={styles.sourceBadge}>
                    <Text style={styles.sourceBadgeText}>{commitmentSourceLabel(c.source)}</Text>
                  </View>
                  <Text style={styles.who} numberOfLines={1}>
                    {unknown ? 'התחייבות ממספר לא מוכר' : c.personName}
                  </Text>
                </View>
                <Text style={styles.meta}>
                  {c.owner === 'me' ? 'עליי' : 'עליו/ה'}
                  {c.sourceChatName ? ` · ${c.sourceChatName}` : ''}
                  {` · ${sourceTimeLabel(new Date(c.sourceTs ?? c.createdAt).getTime())}`}
                  {c.dueInferred ? ` · ${dueLabel(c.dueInferred)}` : ''}
                </Text>
                {unknownDetail ? <Text style={styles.snippet}>{unknownDetail}</Text> : null}
                <Text style={styles.content}>{c.content}</Text>
                {c.sourceSnippet ? (
                  <Text style={[styles.snippet, styles.quote]} numberOfLines={2}>{c.sourceSnippet}</Text>
                ) : null}
                {c.sourceReason ? <Text style={styles.reason}>למה: {c.sourceReason}</Text> : null}
                {c.sourceTs != null ? <CommitmentContextToggle commitmentId={c.id} /> : null}
                {hasLink ? (
                  <Pressable onPress={() => openSource(c)} style={styles.linkBtn} accessibilityRole="link" hitSlop={6}>
                    <Text style={styles.linkText}>{sourceLinkLabel(c.source)}{c.source === 'email' ? ' ↗' : ''}</Text>
                  </Pressable>
                ) : null}

                <View style={styles.actions}>
                  {!unknown ? (
                    <>
                      <Pressable
                        style={[styles.btn, styles.btnPrimary, busy && styles.disabled]}
                        disabled={busy}
                        onPress={() => act(c.id, 'accept')}
                        accessibilityRole="button"
                        accessibilityLabel={`קבל: ${c.content}`}
                      >
                        <Text style={styles.btnPrimaryText}>קבל</Text>
                      </Pressable>
                      <Pressable
                        style={[styles.btn, busy && styles.disabled]}
                        disabled={busy}
                        onPress={() => {
                          setLastAccepted(null)
                          setEditingId(c.id)
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={`ערוך לפני קבלה: ${c.content}`}
                      >
                        <Text style={styles.btnText}>ערוך לפני קבלה</Text>
                      </Pressable>
                    </>
                  ) : (
                    <>
                      <Pressable
                        style={[styles.btn, styles.btnPrimary, busy && styles.disabled]}
                        disabled={busy}
                        onPress={() => void saveContact(c.id)}
                        accessibilityRole="button"
                      >
                        <Text style={styles.btnPrimaryText}>שמור לאנשי קשר</Text>
                      </Pressable>
                      <Pressable
                        style={[styles.btn, busy && styles.disabled]}
                        disabled={busy}
                        onPress={() => toggleLinking(c.id)}
                        accessibilityRole="button"
                        accessibilityState={{ expanded: linkingId === c.id }}
                      >
                        <Text style={styles.btnText}>שייך לאיש קשר קיים</Text>
                      </Pressable>
                    </>
                  )}
                  <Pressable
                    style={[styles.btn, busy && styles.disabled]}
                    disabled={busy}
                    onPress={() => act(c.id, 'dismiss')}
                    accessibilityRole="button"
                    accessibilityLabel={`דחה: ${c.content}`}
                  >
                    <Text style={styles.btnText}>דחה</Text>
                  </Pressable>
                </View>

                {unknown && linkingId === c.id ? (
                  <View style={styles.linkBox}>
                    <TextInput
                      value={personQuery}
                      onChangeText={setPersonQuery}
                      placeholder="חיפוש איש קשר"
                      placeholderTextColor={colors.textFaint}
                      style={styles.input}
                      textAlign="right"
                      autoFocus
                      accessibilityLabel="חיפוש איש קשר"
                    />
                    {contacts === null && !contactError ? (
                      <ActivityIndicator color={colors.accent} />
                    ) : contactMatches.length === 0 && !contactError ? (
                      <Text style={styles.reason}>אין אנשי קשר תואמים</Text>
                    ) : (
                      contactMatches.map((p) => (
                        <Pressable
                          key={p.id}
                          style={[styles.contactRow, busy && styles.disabled]}
                          disabled={busy}
                          onPress={() => void linkContact(c.id, p.id)}
                          accessibilityRole="button"
                          accessibilityLabel={`שייך ל${p.name}`}
                        >
                          <Text style={styles.contactName}>{p.name}</Text>
                        </Pressable>
                      ))
                    )}
                    {contactError ? <Text style={styles.inlineError}>{contactError}</Text> : null}
                  </View>
                ) : null}
              </View>
            )
          }}
        />
      )}

      <CommitmentTaskSheet
        commitmentId={editingId}
        title="ערוך לפני קבלה"
        saveLabel="צור משימה וקבל"
        linkErrorPrefix="המשימה נוצרה אבל ההתחייבות לא אושרה"
        onClose={() => setEditingId(null)}
        link={async (commitmentId, taskId) => {
          if (!token) throw new Error('לא מחובר')
          await acceptCommitmentWithTask(token, commitmentId, taskId)
        }}
        onDone={(commitmentId) => {
          setEditingId(null)
          setItems((prev) => prev.filter((c) => c.id !== commitmentId))
          setLastAccepted('נוצרה משימה')
        }}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  top: { flexDirection: 'row-reverse', alignItems: 'center', paddingTop: 8, paddingStart: 16 },
  chipsWrap: { flex: 1 },
  countPill: {
    minWidth: 28,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.pill,
    alignItems: 'center',
  },
  countText: { color: colors.text, fontSize: 12, fontWeight: '600' },
  notice: { flexDirection: 'row-reverse', alignItems: 'center', paddingHorizontal: 16, minHeight: 44 },
  noticeText: { color: colors.accent, fontSize: 13, writingDirection: 'rtl' },
  noticeLink: { minHeight: 44, justifyContent: 'center' },
  noticeLinkText: { color: colors.accent, fontSize: 13, fontWeight: '700', textDecorationLine: 'underline', writingDirection: 'rtl' },
  loader: { marginTop: 32 },
  error: { color: colors.error, textAlign: 'center', marginTop: 32, writingDirection: 'rtl' },
  retry: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  list: { padding: 12, gap: 10, paddingBottom: 32 },
  empty: { color: colors.textMuted, fontSize: 14, lineHeight: 21, textAlign: 'right', writingDirection: 'rtl' },
  card: {
    backgroundColor: colors.surfaceCard,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.card,
    padding: 12,
    gap: 4,
  },
  headRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  avatar: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.bg, fontSize: 12, fontWeight: '700' },
  sourceBadge: { backgroundColor: colors.pill, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 1 },
  sourceBadgeText: { color: colors.textMuted, fontSize: 11 },
  who: { flex: 1, color: colors.text, fontSize: 13, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl' },
  meta: { color: colors.textFaint, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
  content: { color: colors.text, fontSize: 15, lineHeight: 21, textAlign: 'right', writingDirection: 'rtl' },
  snippet: { color: colors.textMuted, fontSize: 12, lineHeight: 17, textAlign: 'right', writingDirection: 'rtl' },
  quote: { borderRightWidth: 2, borderRightColor: colors.navDivider, paddingRight: 8, marginTop: 2 },
  reason: { color: colors.textFaint, fontSize: 12, lineHeight: 17, textAlign: 'right', writingDirection: 'rtl' },
  linkBtn: { minHeight: 36, justifyContent: 'center', alignSelf: 'flex-end' },
  linkText: { color: colors.accent, fontSize: 12, fontWeight: '600', writingDirection: 'rtl' },
  actions: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  btn: {
    minHeight: 44,
    justifyContent: 'center',
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.button,
    paddingHorizontal: 14,
  },
  btnPrimary: { backgroundColor: colors.accent, borderColor: colors.accent },
  btnText: { color: colors.text, fontSize: 13, writingDirection: 'rtl' },
  btnPrimaryText: { color: colors.bg, fontSize: 13, fontWeight: '700', writingDirection: 'rtl' },
  disabled: { opacity: 0.5 },
  linkBox: { marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.navDivider, gap: 6 },
  input: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    color: colors.text,
    fontSize: 14,
    minHeight: 44,
    paddingHorizontal: 12,
    writingDirection: 'rtl',
  },
  contactRow: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: radius.button, backgroundColor: colors.surfaceRaised },
  contactName: { color: colors.text, fontSize: 14, textAlign: 'right', writingDirection: 'rtl' },
  inlineError: { color: colors.error, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
})
