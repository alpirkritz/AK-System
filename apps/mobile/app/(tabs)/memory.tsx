import { useFocusEffect } from 'expo-router'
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
import { Card } from '../../components/Card'
import { FilterChips } from '../../components/FilterChips'
import { useBringFocusedFieldIntoView } from '../../components/KeyboardSafe'
import { useAuth } from '../../lib/auth'
import {
  deleteMemory,
  fetchHugoInstructions,
  setHugoInstructions,
  toggleMemoryPin,
} from '../../lib/data'
import {
  acceptMemoryProposal,
  createMemoryItem,
  fetchMemoryItems,
  fetchMemoryProposalCount,
  fetchMemoryProposals,
  fetchOwnerProfile,
  rejectMemoryProposals,
  saveOwnerProfileText,
  updateMemoryContent,
  type MemoryItem,
  type OwnerProfile,
} from '../../lib/data-secondary'
import {
  MEMORY_KIND_LABEL,
  MEMORY_SOURCE_LABEL,
  evidenceLabel,
  memoryLinkText,
  memoryListFilter,
} from '../../lib/secondary-format'
import { colors, radius } from '../../lib/theme'

type KindFilter = 'all' | 'memory' | 'knowledge' | 'instruction'
type ScopeFilter = 'all' | 'global' | 'scoped'
type NewKind = 'memory' | 'knowledge'

const SCOPE_CHIPS = [
  { key: 'all', label: 'כל הקישורים' },
  { key: 'global', label: 'כלליים' },
  { key: 'scoped', label: 'מקושרים' },
]

const PROPOSALS_KEY = 'proposals'

function sortMemories(rows: MemoryItem[]): MemoryItem[] {
  return [...rows].sort((a, b) => {
    const ap = a.pinned ? 1 : 0
    const bp = b.pinned ? 1 : 0
    if (ap !== bp) return bp - ap
    return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')
  })
}

export default function MemoryScreen() {
  const { token } = useAuth()

  // Standing instructions
  const [instructions, setInstructions] = useState('')
  const [instructionsEnabled, setInstructionsEnabled] = useState(true)
  const [instrDirty, setInstrDirty] = useState(false)
  const [savingInstructions, setSavingInstructions] = useState(false)

  // Owner profile
  const [profile, setProfile] = useState<OwnerProfile | null>(null)
  const [roles, setRoles] = useState('')
  const [principles, setPrinciples] = useState('')
  const [profileDirty, setProfileDirty] = useState(false)
  const [savingProfile, setSavingProfile] = useState(false)

  // Memory list
  const [kindFilter, setKindFilter] = useState<KindFilter>('all')
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('all')
  const [showProposals, setShowProposals] = useState(false)
  const [memories, setMemories] = useState<MemoryItem[]>([])
  const [proposals, setProposals] = useState<MemoryItem[]>([])
  /** Content of active memories by id, to show what a proposal would replace. */
  const [activeContent, setActiveContent] = useState<Record<string, string>>({})
  const [proposalCount, setProposalCount] = useState(0)
  const [listLoading, setListLoading] = useState(false)

  // Create
  const [newContent, setNewContent] = useState('')
  const [newKind, setNewKind] = useState<NewKind>('memory')
  const [creating, setCreating] = useState(false)

  // Edit memory / proposals
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editContent, setEditContent] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [proposalEdits, setProposalEdits] = useState<Record<string, string>>({})
  const [proposalBusy, setProposalBusy] = useState<string | null>(null)

  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const listRef = useRef<FlatList<MemoryItem>>(null)
  useBringFocusedFieldIntoView(listRef)
  const hasLoadedOnce = useRef(false)
  /** Bumped per request, so a slow answer for an old tab cannot overwrite the current one. */
  const loadSeq = useRef(0)
  // Read inside `load` without making it depend on every keystroke.
  const instrDirtyRef = useRef(false)
  const profileDirtyRef = useRef(false)
  instrDirtyRef.current = instrDirty
  profileDirtyRef.current = profileDirty

  useEffect(() => {
    return () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current)
    }
  }, [])

  const flash = (msg: string) => {
    setNotice(msg)
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice(null), 2500)
  }

  const load = useCallback(
    async (mode: 'initial' | 'refresh' | 'silent' = 'initial') => {
      if (!token) return
      if (mode === 'refresh') setRefreshing(true)
      else if (mode === 'initial') setLoading(true)
      else setListLoading(true)
      setError(null)
      const seq = ++loadSeq.current
      try {
        const [inst, count, list, props, active, prof] = await Promise.all([
          fetchHugoInstructions(token),
          fetchMemoryProposalCount(token).catch(() => 0),
          showProposals ? Promise.resolve(null) : fetchMemoryItems(token, memoryListFilter(kindFilter, scopeFilter)),
          showProposals ? fetchMemoryProposals(token) : Promise.resolve(null),
          showProposals ? fetchMemoryItems(token, { limit: 500 }).catch(() => []) : Promise.resolve(null),
          // The profile card is an extra: a failure there must not blank the whole screen.
          fetchOwnerProfile(token).catch(() => null),
        ])
        if (seq !== loadSeq.current) return
        // A background refresh must not clobber text the user is in the middle of typing.
        if (!instrDirtyRef.current) {
          setInstructions(inst.content ?? '')
          setInstructionsEnabled(inst.enabled ?? true)
        }
        if (prof && !profileDirtyRef.current) {
          setProfile(prof)
          setRoles(prof.roles)
          setPrinciples(prof.principles)
        }
        setProposalCount(count)
        if (list) setMemories(sortMemories(list))
        if (props) setProposals(props)
        if (active) setActiveContent(Object.fromEntries(active.map((m) => [m.id, m.content])))
        hasLoadedOnce.current = true
      } catch (err) {
        if (seq === loadSeq.current) setError(err instanceof Error ? err.message : 'טעינה נכשלה')
      } finally {
        if (seq === loadSeq.current) {
          setLoading(false)
          setRefreshing(false)
          setListLoading(false)
        }
      }
    },
    [token, kindFilter, scopeFilter, showProposals],
  )

  // First load, and again whenever the tab or the scope filter changes.
  useEffect(() => {
    void load(hasLoadedOnce.current ? 'silent' : 'initial')
  }, [load])

  useFocusEffect(
    useCallback(() => {
      if (!token || !hasLoadedOnce.current) return
      void load('silent')
    }, [token, load]),
  )

  const onSaveInstructions = async () => {
    if (!token) return
    setSavingInstructions(true)
    setError(null)
    try {
      await setHugoInstructions(token, instructions.trim(), instructionsEnabled)
      setInstrDirty(false)
      flash('ההוראות נשמרו')
    } catch {
      setError('שמירת ההוראות נכשלה')
    } finally {
      setSavingInstructions(false)
    }
  }

  const onSaveProfile = async () => {
    if (!token) return
    setSavingProfile(true)
    setError(null)
    try {
      await saveOwnerProfileText(token, { roles: roles.trim(), principles: principles.trim() })
      setProfileDirty(false)
      flash('נשמר')
    } catch (err) {
      setError(`השמירה נכשלה: ${err instanceof Error ? err.message : ''}`)
    } finally {
      setSavingProfile(false)
    }
  }

  const onCreateMemory = async () => {
    if (!token || !newContent.trim()) return
    setCreating(true)
    setError(null)
    try {
      await createMemoryItem(token, { content: newContent.trim(), kind: newKind })
      setNewContent('')
      flash('נוסף לזיכרון')
      await load('silent')
    } catch (err) {
      setError(`שגיאה: ${err instanceof Error ? err.message : 'יצירת זיכרון נכשלה'}`)
    } finally {
      setCreating(false)
    }
  }

  const onTogglePin = async (mem: MemoryItem) => {
    if (!token) return
    const pinned = !mem.pinned
    const prev = memories
    setMemories((rows) => sortMemories(rows.map((r) => (r.id === mem.id ? { ...r, pinned } : r))))
    try {
      await toggleMemoryPin(token, mem.id, pinned)
    } catch {
      setMemories(prev)
      setError('עדכון נעיצה נכשל')
    }
  }

  const onSaveEdit = async (mem: MemoryItem) => {
    const content = editContent.trim()
    if (!token || !content) return
    setSavingEdit(true)
    setError(null)
    try {
      await updateMemoryContent(token, mem.id, content)
      setMemories((rows) => rows.map((r) => (r.id === mem.id ? { ...r, content } : r)))
      setEditingId(null)
    } catch (err) {
      setError(`שגיאה: ${err instanceof Error ? err.message : 'העדכון נכשל'}`)
    } finally {
      setSavingEdit(false)
    }
  }

  const onDelete = (mem: MemoryItem) => {
    Alert.alert('למחוק את הפריט?', mem.content.slice(0, 80), [
      { text: 'ביטול', style: 'cancel' },
      {
        text: 'מחק',
        style: 'destructive',
        onPress: async () => {
          if (!token) return
          const prev = memories
          setMemories((rows) => rows.filter((r) => r.id !== mem.id))
          try {
            await deleteMemory(token, mem.id)
            flash('נמחק')
          } catch {
            setMemories(prev)
            setError('מחיקה נכשלה')
          }
        },
      },
    ])
  }

  const dropProposals = (ids: string[]) => {
    const gone = new Set(ids)
    setProposals((rows) => rows.filter((r) => !gone.has(r.id)))
    setProposalCount((n) => Math.max(0, n - ids.length))
    setProposalEdits((s) => Object.fromEntries(Object.entries(s).filter(([id]) => !gone.has(id))))
  }

  const onAcceptProposal = async (p: MemoryItem) => {
    if (!token) return
    const edited = proposalEdits[p.id]
    if (edited !== undefined && !edited.trim()) return
    setProposalBusy(p.id)
    setError(null)
    try {
      await acceptMemoryProposal(token, p.id, edited !== undefined ? edited.trim() : undefined)
      dropProposals([p.id])
      flash('נוסף לזיכרון')
    } catch (err) {
      setError(`שגיאה: ${err instanceof Error ? err.message : 'השמירה נכשלה'}`)
    } finally {
      setProposalBusy(null)
    }
  }

  const rejectIds = async (ids: string[]) => {
    if (!token || ids.length === 0) return
    setProposalBusy(ids.length === 1 ? ids[0]! : 'all')
    setError(null)
    try {
      await rejectMemoryProposals(token, ids)
      dropProposals(ids)
    } catch (err) {
      setError(`שגיאה: ${err instanceof Error ? err.message : 'הדחייה נכשלה'}`)
    } finally {
      setProposalBusy(null)
    }
  }

  const onRejectAll = () => {
    const ids = proposals.map((p) => p.id)
    Alert.alert('דחה הכל', `לדחות את כל ${ids.length} ההצעות?`, [
      { text: 'ביטול', style: 'cancel' },
      { text: 'דחה הכל', style: 'destructive', onPress: () => void rejectIds(ids) },
    ])
  }

  const kindChips = useMemo(
    () => [
      { key: 'all', label: 'הכל' },
      { key: 'memory', label: 'זיכרונות' },
      { key: 'knowledge', label: 'ידע' },
      { key: 'instruction', label: 'הוראות' },
      { key: PROPOSALS_KEY, label: proposalCount > 0 ? `הצעות (${proposalCount})` : 'הצעות' },
    ],
    [proposalCount],
  )

  const onSelectTab = (key: string) => {
    setEditingId(null)
    if (key === PROPOSALS_KEY) {
      setShowProposals(true)
      return
    }
    setShowProposals(false)
    setKindFilter(key as KindFilter)
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} size="large" />
      </View>
    )
  }

  const ageDays = profile?.updatedAt
    ? Math.max(0, Math.floor((Date.now() - new Date(profile.updatedAt).getTime()) / 86_400_000))
    : null

  const header = (
    <View style={styles.headerBlock}>
      <Text style={styles.pageTitle}>זיכרון והוראות לראש מטה</Text>
      <Text style={styles.pageHint}>
        הוראות קבועות, זיכרונות וידע — נשמרים תמיד. זיכרון כללי נכנס לכל שיחה; זיכרון שמקושר לאדם, פרויקט או נושא נכנס
        רק כשהשיחה עוסקת בהם.
      </Text>

      {profile ? (
        <Card style={styles.block}>
          <Text style={styles.cardTitle}>מי אני ומה חשוב עכשיו</Text>
          <Text style={styles.cardHint}>
            כל הסוכנים רואים את זה. הוגו מדרג כל מה שהוא אומר לך מול העדיפויות, לפי הסדר.
            {ageDays !== null ? ` · עודכן לפני ${ageDays} ימים` : ''}
          </Text>
          <Text style={styles.label}>תפקידים</Text>
          <TextInput
            value={roles}
            onChangeText={(t) => {
              setRoles(t)
              setProfileDirty(true)
            }}
            placeholder="לדוגמה: CTO ב-Dragontail; יועץ עצמאי; שותף ב-DAZ"
            placeholderTextColor={colors.textFaint}
            style={[styles.input, styles.inputShort]}
            multiline
            maxLength={1000}
            textAlignVertical="top"
            textAlign="right"
            accessibilityLabel="תפקידים"
          />
          {profile.priorities.length > 0 ? (
            <>
              <Text style={styles.label}>עדיפויות (החשובה ראשונה)</Text>
              {profile.priorities.map((p, i) => (
                <Text key={p.id ?? `${i}-${p.title}`} style={styles.priority}>
                  {i + 1}. {p.title}
                  {p.until ? ` · עד ${p.until.split('-').reverse().slice(0, 2).join('/')}` : ''}
                </Text>
              ))}
            </>
          ) : null}
          <Text style={styles.label}>עקרונות</Text>
          <TextInput
            value={principles}
            onChangeText={(t) => {
              setPrinciples(t)
              setProfileDirty(true)
            }}
            placeholder="לדוגמה: משפחה לפני 19:00; לא מתחייב בלי לבדוק עומס"
            placeholderTextColor={colors.textFaint}
            style={[styles.input, styles.inputShort]}
            multiline
            maxLength={1500}
            textAlignVertical="top"
            textAlign="right"
            accessibilityLabel="עקרונות"
          />
          <View style={styles.rowActions}>
            <Pressable
              onPress={() => void onSaveProfile()}
              disabled={savingProfile || !profileDirty}
              style={[styles.primaryBtn, (savingProfile || !profileDirty) && styles.disabled]}
              accessibilityRole="button"
              accessibilityLabel="שמור פרופיל"
            >
              <Text style={styles.primaryText}>{savingProfile ? 'שומר…' : 'שמור'}</Text>
            </Pressable>
            {profileDirty ? <Text style={styles.dirty}>שינויים לא שמורים</Text> : null}
          </View>
        </Card>
      ) : null}

      <Card style={styles.block}>
        <Text style={styles.cardTitle}>הוראות קבועות</Text>
        <Text style={styles.cardHint}>
          איך ראש מטה והסוכנים צריכים לעבוד תמיד. לדוגמה: "תמיד תענה בקצרה", "אל תציע לפתוח Notion".
        </Text>
        <TextInput
          value={instructions}
          onChangeText={(t) => {
            setInstructions(t)
            setInstrDirty(true)
          }}
          placeholder="כתוב כאן הוראות קבועות…"
          placeholderTextColor={colors.textFaint}
          style={[styles.input, styles.inputTall]}
          multiline
          textAlignVertical="top"
          textAlign="right"
          accessibilityLabel="הוראות קבועות"
        />
        <View style={styles.rowActions}>
          <Pressable
            onPress={() => void onSaveInstructions()}
            disabled={savingInstructions || !instrDirty}
            style={[styles.primaryBtn, (savingInstructions || !instrDirty) && styles.disabled]}
            accessibilityRole="button"
            accessibilityLabel="שמור הוראות"
          >
            <Text style={styles.primaryText}>{savingInstructions ? 'שומר…' : 'שמור הוראות'}</Text>
          </Pressable>
          {instrDirty ? <Text style={styles.dirty}>שינויים לא שמורים</Text> : null}
        </View>
      </Card>

      <Card style={styles.block}>
        <Text style={styles.cardTitle}>הוסף זיכרון / ידע</Text>
        <View style={styles.rowActions}>
          {(['memory', 'knowledge'] as NewKind[]).map((k) => {
            const active = newKind === k
            return (
              <Pressable
                key={k}
                onPress={() => setNewKind(k)}
                style={[styles.kindBtn, active && styles.kindBtnActive]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <Text style={[styles.kindText, active && styles.kindTextActive]}>
                  {k === 'memory' ? 'זיכרון קצר' : 'ידע (תוכן ארוך)'}
                </Text>
              </Pressable>
            )
          })}
        </View>
        <TextInput
          value={newContent}
          onChangeText={setNewContent}
          placeholder={
            newKind === 'knowledge'
              ? 'הדבק כאן תוכן ארוך (מסמך, פרטים על אדם/פרויקט)…'
              : 'לדוגמה: אני מעדיף פגישות בבוקר; קוראים לשותף שלי דני'
          }
          placeholderTextColor={colors.textFaint}
          style={[styles.input, newKind === 'knowledge' ? styles.inputTall : styles.inputShort]}
          multiline
          textAlignVertical="top"
          textAlign="right"
          accessibilityLabel="תוכן הזיכרון"
        />
        <Text style={styles.cardHint}>בלי קישור — הזיכרון יהיה כללי ויכנס לכל שיחה.</Text>
        <View style={styles.rowActions}>
          <Pressable
            onPress={() => void onCreateMemory()}
            disabled={creating || !newContent.trim()}
            style={[styles.primaryBtn, (creating || !newContent.trim()) && styles.disabled]}
            accessibilityRole="button"
            accessibilityLabel="הוסף זיכרון"
          >
            <Text style={styles.primaryText}>{creating ? 'מוסיף…' : 'הוסף'}</Text>
          </Pressable>
        </View>
      </Card>

      {!showProposals ? (
        <View style={styles.chipsBleed}>
          <FilterChips items={SCOPE_CHIPS} selectedKey={scopeFilter} onSelect={(k) => setScopeFilter(k as ScopeFilter)} />
        </View>
      ) : null}
      <View style={styles.chipsBleed}>
        <FilterChips
          scrollable
          items={kindChips}
          selectedKey={showProposals ? PROPOSALS_KEY : kindFilter}
          onSelect={onSelectTab}
        />
      </View>
      {showProposals && proposals.length > 0 ? (
        <Pressable
          onPress={onRejectAll}
          disabled={proposalBusy !== null}
          style={styles.rejectAll}
          accessibilityRole="button"
        >
          <Text style={styles.actionText}>דחה הכל</Text>
        </Pressable>
      ) : null}
      {listLoading ? <ActivityIndicator color={colors.accent} /> : null}
    </View>
  )

  const renderMemory = (item: MemoryItem) => (
    <Card>
      {editingId === item.id ? (
        <View style={styles.editBlock}>
          <TextInput
            value={editContent}
            onChangeText={setEditContent}
            style={[styles.input, styles.inputShort]}
            multiline
            textAlignVertical="top"
            textAlign="right"
            autoFocus
            accessibilityLabel="עריכת זיכרון"
          />
          <View style={styles.rowActions}>
            <Pressable
              onPress={() => void onSaveEdit(item)}
              disabled={savingEdit || !editContent.trim()}
              style={[styles.primaryBtn, (savingEdit || !editContent.trim()) && styles.disabled]}
              accessibilityRole="button"
            >
              <Text style={styles.primaryText}>{savingEdit ? 'שומר…' : 'שמור'}</Text>
            </Pressable>
            <Pressable onPress={() => setEditingId(null)} style={styles.secondaryBtn} accessibilityRole="button">
              <Text style={styles.secondaryText}>ביטול</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <>
          <View style={styles.memoryRow}>
            <Text style={styles.memoryText}>{item.content}</Text>
            {item.pinned ? <Text style={styles.pinBadge}>📌</Text> : null}
          </View>
          {item.links.length > 0 ? (
            <View style={styles.linkChips}>
              {item.links.map((l) => (
                <View key={`${l.kind}:${l.entityId}`} style={styles.linkChip}>
                  <Text style={styles.linkChipText}>{memoryLinkText(l)}</Text>
                </View>
              ))}
            </View>
          ) : null}
          <Text style={styles.kindLine}>
            {MEMORY_KIND_LABEL[item.kind] ?? item.kind} · {MEMORY_SOURCE_LABEL[item.source] ?? item.source}
          </Text>
          <View style={styles.memoryActions}>
            <Pressable
              onPress={() => void onTogglePin(item)}
              style={styles.actionBtn}
              accessibilityRole="button"
              accessibilityLabel={item.pinned ? 'בטל נעיצה' : 'נעץ'}
            >
              <Text style={styles.actionText}>{item.pinned ? 'בטל נעיצה' : 'נעץ'}</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setEditingId(item.id)
                setEditContent(item.content)
              }}
              style={styles.actionBtn}
              accessibilityRole="button"
              accessibilityLabel="ערוך זיכרון"
            >
              <Text style={styles.actionText}>ערוך</Text>
            </Pressable>
            <Pressable
              onPress={() => onDelete(item)}
              style={styles.actionBtn}
              accessibilityRole="button"
              accessibilityLabel="מחק זיכרון"
            >
              <Text style={styles.deleteText}>מחק</Text>
            </Pressable>
          </View>
        </>
      )}
    </Card>
  )

  const renderProposal = (p: MemoryItem) => {
    const edited = proposalEdits[p.id]
    const isEditing = edited !== undefined
    const replaced = p.replacesMemoryId ? activeContent[p.replacesMemoryId] : null
    const evidence = evidenceLabel(p.evidence)
    const busy = proposalBusy === p.id || proposalBusy === 'all'
    return (
      <Card>
        <View style={styles.editBlock}>
          {isEditing ? (
            <TextInput
              value={edited}
              onChangeText={(t) => setProposalEdits((s) => ({ ...s, [p.id]: t }))}
              style={[styles.input, styles.inputShort]}
              multiline
              textAlignVertical="top"
              textAlign="right"
              autoFocus
              accessibilityLabel="עריכת הצעה"
            />
          ) : (
            <Text style={styles.memoryText}>{p.content}</Text>
          )}
          {replaced ? <Text style={styles.replaced}>{replaced}</Text> : null}
          {p.links.length > 0 ? (
            <View style={styles.linkChips}>
              {p.links.map((l) => (
                <View key={`${l.kind}:${l.entityId}`} style={styles.linkChip}>
                  <Text style={styles.linkChipText}>{memoryLinkText(l)}</Text>
                </View>
              ))}
            </View>
          ) : null}
          {evidence ? <Text style={styles.kindLine}>מתוך: {evidence}</Text> : null}
          <View style={styles.rowActions}>
            <Pressable
              onPress={() => void onAcceptProposal(p)}
              disabled={busy || (isEditing && !edited.trim())}
              style={[styles.primaryBtn, (busy || (isEditing && !edited.trim())) && styles.disabled]}
              accessibilityRole="button"
            >
              <Text style={styles.primaryText}>{isEditing ? 'שמור עריכה' : 'שמור'}</Text>
            </Pressable>
            {!isEditing ? (
              <Pressable
                onPress={() => setProposalEdits((s) => ({ ...s, [p.id]: p.content }))}
                disabled={busy}
                style={styles.secondaryBtn}
                accessibilityRole="button"
              >
                <Text style={styles.secondaryText}>ערוך ושמור</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => void rejectIds([p.id])}
              disabled={busy}
              style={[styles.secondaryBtn, busy && styles.disabled]}
              accessibilityRole="button"
            >
              <Text style={styles.secondaryText}>דחה</Text>
            </Pressable>
          </View>
        </View>
      </Card>
    )
  }

  return (
    <View style={styles.flex}>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}

      <FlatList
        ref={listRef}
        data={showProposals ? proposals : memories}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void load('refresh')} tintColor={colors.accent} />
        }
        ListHeaderComponent={header}
        ListEmptyComponent={
          listLoading ? null : (
            <Card>
              <Text style={styles.emptyText}>
                {showProposals
                  ? 'אין הצעות חדשות. הן נוצרות כל לילה מהפגישות והשיחות של היום.'
                  : 'אין פריטים עדיין.'}
              </Text>
            </Card>
          )
        }
        renderItem={({ item }) => (showProposals ? renderProposal(item) : renderMemory(item))}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  listContent: { padding: 16, paddingBottom: 32, gap: 10 },
  headerBlock: { gap: 10, marginBottom: 4 },
  pageTitle: { color: colors.text, fontSize: 20, fontWeight: '700', textAlign: 'right', writingDirection: 'rtl' },
  pageHint: { color: colors.textFaint, fontSize: 12, lineHeight: 18, textAlign: 'right', writingDirection: 'rtl' },
  block: { gap: 8 },
  cardTitle: { color: colors.text, fontSize: 15, fontWeight: '700', textAlign: 'right', writingDirection: 'rtl' },
  cardHint: { color: colors.textFaint, fontSize: 12, lineHeight: 18, textAlign: 'right', writingDirection: 'rtl' },
  label: { color: colors.textMuted, fontSize: 12, textAlign: 'right', writingDirection: 'rtl', marginTop: 4 },
  priority: { color: colors.text, fontSize: 14, lineHeight: 20, textAlign: 'right', writingDirection: 'rtl' },
  input: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 15,
    lineHeight: 22,
    writingDirection: 'rtl',
  },
  inputShort: { minHeight: 72 },
  inputTall: { minHeight: 132 },
  rowActions: { flexDirection: 'row-reverse', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  primaryBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.button,
    minHeight: 44,
    paddingHorizontal: 18,
    justifyContent: 'center',
  },
  primaryText: { color: colors.bg, fontWeight: '700', fontSize: 14, writingDirection: 'rtl' },
  secondaryBtn: {
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.button,
    minHeight: 44,
    paddingHorizontal: 16,
    justifyContent: 'center',
  },
  secondaryText: { color: colors.text, fontSize: 14, writingDirection: 'rtl' },
  disabled: { opacity: 0.45 },
  dirty: { color: colors.accent, fontSize: 12, writingDirection: 'rtl' },
  kindBtn: {
    minHeight: 44,
    paddingHorizontal: 14,
    justifyContent: 'center',
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceHover,
  },
  kindBtnActive: { backgroundColor: colors.accent + '22', borderColor: colors.accent + '44' },
  kindText: { color: colors.textFaint, fontSize: 13, writingDirection: 'rtl' },
  kindTextActive: { color: colors.accent, fontWeight: '600' },
  // FilterChips pads itself by 16; cancel the list's own padding so the chips line up with cards.
  chipsBleed: { marginHorizontal: -16 },
  rejectAll: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', paddingHorizontal: 4 },
  editBlock: { gap: 8 },
  memoryRow: { flexDirection: 'row-reverse', gap: 8, alignItems: 'flex-start' },
  memoryText: {
    flex: 1,
    color: colors.text,
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  replaced: {
    color: colors.textFaint,
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'right',
    writingDirection: 'rtl',
    textDecorationLine: 'line-through',
  },
  pinBadge: { fontSize: 16 },
  linkChips: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  linkChip: { backgroundColor: colors.pill, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
  linkChipText: { color: colors.textMuted, fontSize: 11, writingDirection: 'rtl' },
  kindLine: { color: colors.textFaint, fontSize: 11, textAlign: 'right', writingDirection: 'rtl', marginTop: 8 },
  memoryActions: {
    flexDirection: 'row-reverse',
    gap: 4,
    marginTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: 4,
  },
  actionBtn: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center' },
  actionText: { color: colors.accent, fontSize: 13, writingDirection: 'rtl' },
  deleteText: { color: colors.error, fontSize: 13, writingDirection: 'rtl' },
  emptyText: { color: colors.textMuted, fontSize: 14, textAlign: 'center', writingDirection: 'rtl' },
  error: { color: colors.error, textAlign: 'center', writingDirection: 'rtl', padding: 12 },
  notice: { color: colors.success, textAlign: 'center', writingDirection: 'rtl', padding: 12 },
})
