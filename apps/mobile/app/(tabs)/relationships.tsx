import { useCallback, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native'
import { Text, TextInput } from '../../components/Text'
import { useFocusEffect, useRouter, type Href } from 'expo-router'
import { useBringFocusedFieldIntoView } from '../../components/KeyboardSafe'
import { useAuth } from '../../lib/auth'
import { saveWarmthNote } from '../../lib/data'
import {
  acknowledgeAttention,
  fetchFullRelationshipBoard,
  runAnalysisBacklog,
  type BoardCard,
  type BoardSummary,
} from '../../lib/data-secondary'
import {
  ATTENTION_REASON_LABELS,
  ATTENTION_STATUS_LABELS,
  CIRCLE_SECTIONS,
  CONTACT_CHANNEL_LABELS,
  PERSON_SECTIONS,
  dayLabel,
  fmtScore,
  oneOnOneInviteUrl,
  personSection,
  trendLabel,
} from '../../lib/secondary-format'
import { formatSentiment } from '../../lib/warmth-format'
import { colors, radius } from '../../lib/theme'

type PillTone = { bg: string; fg: string; border: string }

// Same tones as the web card (components/relationship/RelationshipCard.tsx).
const PILL: Record<'warming' | 'cooling' | 'stable' | 'none', PillTone> = {
  cooling: { bg: 'rgba(234,179,8,0.12)', fg: '#facc15', border: 'rgba(234,179,8,0.35)' },
  warming: { bg: 'rgba(34,197,94,0.12)', fg: '#4ade80', border: 'rgba(34,197,94,0.35)' },
  stable: { bg: 'rgba(96,165,250,0.12)', fg: '#93c5fd', border: 'rgba(96,165,250,0.3)' },
  none: { bg: 'rgba(122,137,171,0.12)', fg: '#97a4c2', border: 'rgba(122,137,171,0.3)' },
}

const STATUS_PILL: Record<string, PillTone> = {
  needs_1on1: PILL.cooling,
  good: PILL.warming,
  steady: PILL.stable,
}

export default function RelationshipsScreen() {
  const { token } = useAuth()
  const router = useRouter()
  const [people, setPeople] = useState<BoardCard[]>([])
  const [circles, setCircles] = useState<BoardCard[]>([])
  const [summary, setSummary] = useState<BoardSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [runError, setRunError] = useState(false)
  const [lastRun, setLastRun] = useState<{ analysed: number; failed: number } | null>(null)
  const scrollRef = useRef<ScrollView>(null)
  useBringFocusedFieldIntoView(scrollRef)
  const hasLoadedOnce = useRef(false)

  const load = useCallback(async (mode: 'initial' | 'refresh' = 'initial') => {
    if (!token) return
    mode === 'refresh' ? setRefreshing(true) : setLoading(true)
    setError(null)
    try {
      const board = await fetchFullRelationshipBoard(token)
      setPeople(board.people)
      setCircles(board.circles)
      setSummary(board.summary)
      hasLoadedOnce.current = true
    } catch (err) {
      setError(err instanceof Error ? err.message : 'לא הצלחנו לטעון את הקשרים.')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [token])

  useFocusEffect(
    useCallback(() => {
      if (!token) return
      void load(hasLoadedOnce.current ? 'refresh' : 'initial')
    }, [token, load]),
  )

  const save = async (subject: 'person' | 'circle', id: string, note: string | null) => {
    if (!token) return
    if (note && note.trim().length > 280) throw new Error('עד 280 תווים.')
    await saveWarmthNote(token, { subject, id, note: note?.trim() ? note.trim() : null })
    await load('refresh')
  }

  const ack = async (personId: string, value: boolean) => {
    if (!token) return
    await acknowledgeAttention(token, personId, value)
    await load('refresh')
  }

  const pending = summary?.pendingBacklog ?? 0

  const runBacklog = async () => {
    if (!token || running) return
    setRunning(true)
    setRunError(false)
    setLastRun(null)
    try {
      const r = await runAnalysisBacklog(token, 5)
      setLastRun({ analysed: r.analysed, failed: r.failed })
      await load('refresh')
    } catch {
      setRunError(true)
    } finally {
      setRunning(false)
    }
  }

  if (loading && people.length + circles.length === 0 && !summary) {
    return <View style={styles.center}><ActivityIndicator color={colors.accent} /></View>
  }

  const nothingAnalysed = !error && !!summary && summary.analysedMeetings === 0
  const empty = !error && people.length + circles.length === 0
  const allClear = !error && people.length > 0 && !people.some((c) => personSection(c) === 'needs')

  const openCircle = (card: BoardCard) => {
    const meetingId = card.timeline[0]?.meetingId
    if (meetingId) router.push(`/meeting/${meetingId}` as Href)
  }

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.flex}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load('refresh')} tintColor={colors.accent} />}
    >
      <Text style={styles.subtitle}>מי צריך שיחה אישית ממך, לפי הטון בפגישות ולפי מתי דיברתם לאחרונה בכל ערוץ.</Text>
      {error ? (
        <View style={styles.errorBox}>
          <Text style={styles.error}>לא הצלחנו לטעון את הקשרים.</Text>
          <Pressable onPress={() => void load()} style={styles.primaryBtn} accessibilityRole="button"><Text style={styles.primaryText}>נסה שוב</Text></Pressable>
        </View>
      ) : null}

      {summary ? (
        <View style={styles.summary}>
          <View style={styles.stats}>
            <Stat n={summary.analysedMeetings} label="שיחות מנותחות" />
            <Stat n={summary.peopleWithData} label="אנשים" />
            {summary.circlesWithData > 0 ? <Stat n={summary.circlesWithData} label="חוגים" /> : null}
            <Stat n={pending} label="ממתינות לניתוח" dim={pending === 0} />
          </View>
          {lastRun ? (
            <Text style={styles.good}>נותחו {lastRun.analysed}{lastRun.failed > 0 ? ` · ${lastRun.failed} נכשלו` : ''}</Text>
          ) : null}
          {runError ? <Text style={styles.error}>הניתוח נכשל. נסה שוב.</Text> : null}
          {pending > 0 ? (
            <Pressable
              onPress={() => void runBacklog()}
              disabled={running}
              style={[styles.primaryBtn, running && styles.disabled]}
              accessibilityRole="button"
              accessibilityState={{ disabled: running, busy: running }}
            >
              <Text style={styles.primaryText}>{running ? 'מנתח…' : `נתח עכשיו (${Math.min(5, pending)})`}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {nothingAnalysed ? (
        <Text style={styles.subtitle}>
          {pending > 0
            ? `עוד אין שיחות מנותחות. ${pending} שיחות עם סיכום מחכות לניתוח — לחץ ״נתח עכשיו״, או חכה: הניתוח האוטומטי מטפל בכמה שיחות כל 10 דקות.`
            : 'אין שיחות עם סיכום בחצי השנה האחרונה. הקשרים נבנים מסיכומי הפגישות בנושן.'}
        </Text>
      ) : empty ? (
        <Text style={styles.subtitle}>
          {summary
            ? `יש ${summary.analysedMeetings} שיחות מנותחות, אבל אף אחת מהן לא מקושרת לאיש קשר מאושר. קשר אנשים לפגישות כדי שיופיעו פה.`
            : 'אין כרגע קשרים להציג.'}
        </Text>
      ) : null}

      {allClear ? <Text style={[styles.good, styles.allClear]}>אף אחד לא מחכה ל-1:1 כרגע.</Text> : null}

      {PERSON_SECTIONS.map((s) => (
        <Section
          key={s.title}
          title={s.title}
          cards={people.filter((c) => personSection(c) === s.key)}
          subject="person"
          collapsible={!!s.collapsed}
          onOpen={(card) => router.push(`/person/${card.id}` as Href)}
          onSave={save}
          onAck={ack}
        />
      ))}
      {CIRCLE_SECTIONS.map((s) => (
        <Section
          key={s.title}
          title={s.title}
          cards={circles.filter((c) => c.trend === s.trend)}
          subject="circle"
          collapsible={false}
          onOpen={openCircle}
          onSave={save}
          onAck={ack}
        />
      ))}
    </ScrollView>
  )
}

function Stat({ n, label, dim }: { n: number; label: string; dim?: boolean }) {
  return (
    <Text style={[styles.stat, dim && styles.statDim]}>
      <Text style={styles.statNum}>{n}</Text> {label}
    </Text>
  )
}

function Section({
  title,
  cards,
  subject,
  collapsible,
  onOpen,
  onSave,
  onAck,
}: {
  title: string
  cards: BoardCard[]
  subject: 'person' | 'circle'
  collapsible: boolean
  onOpen: (card: BoardCard) => void
  onSave: (subject: 'person' | 'circle', id: string, note: string | null) => Promise<void>
  onAck: (personId: string, value: boolean) => Promise<void>
}) {
  const [open, setOpen] = useState(!collapsible)
  if (cards.length === 0) return null
  const heading = (
    <Text style={styles.sectionTitle}>
      {collapsible ? `${open ? '▾' : '◂'} ` : ''}{title} <Text style={styles.sectionCount}>· {cards.length}</Text>
    </Text>
  )
  return (
    <View style={styles.section}>
      {collapsible ? (
        <Pressable
          onPress={() => setOpen((v) => !v)}
          style={styles.sectionToggle}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
        >
          {heading}
        </Pressable>
      ) : (
        <View style={styles.sectionStatic}>{heading}</View>
      )}
      {open
        ? cards.map((card) => (
            <BoardCardView
              key={card.id}
              card={card}
              subject={subject}
              onOpen={() => onOpen(card)}
              onSave={(note) => onSave(subject, card.id, note)}
              onAck={(value) => onAck(card.id, value)}
            />
          ))
        : null}
    </View>
  )
}

function BoardCardView({
  card,
  subject,
  onOpen,
  onSave,
  onAck,
}: {
  card: BoardCard
  subject: 'person' | 'circle'
  onOpen: () => void
  onSave: (note: string | null) => Promise<void>
  onAck: (value: boolean) => Promise<void>
}) {
  const [writing, setWriting] = useState(false)
  const [draft, setDraft] = useState(card.note ?? '')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ackBusy, setAckBusy] = useState(false)
  const [ackError, setAckError] = useState(false)

  const attention = subject === 'person' ? card.attention ?? null : null
  const pill = attention?.status ? STATUS_PILL[attention.status] ?? PILL.none : PILL[card.trend ?? 'none']
  const pillText = attention?.status ? ATTENTION_STATUS_LABELS[attention.status] ?? attention.status : trendLabel(card, subject)
  const flagged = attention?.status === 'needs_1on1'
  const moving = card.trend === 'cooling' || card.trend === 'warming'
  const bars = [...card.timeline].reverse()
  const canOpen = subject === 'person' || !!card.timeline[0]

  const submit = async (note: string | null) => {
    setBusy(true)
    setError(null)
    setSaved(false)
    try {
      await onSave(note)
      setWriting(false)
      setSaved(true)
    } catch (err) {
      const message = err instanceof Error ? err.message : ''
      setError(message.includes('280') ? 'עד 280 תווים.' : 'לא הצלחנו לשמור. נסה שוב.')
    } finally {
      setBusy(false)
    }
  }

  const sendAck = async (value: boolean) => {
    setAckBusy(true)
    setAckError(false)
    try {
      await onAck(value)
    } catch {
      setAckError(true)
    } finally {
      setAckBusy(false)
    }
  }

  const schedule = () => {
    void Linking.openURL(oneOnOneInviteUrl(card.name, attention?.email)).catch(() =>
      Alert.alert('שגיאה', 'לא ניתן לפתוח את היומן'),
    )
  }

  const facts: string[] = []
  if (card.avgScore != null) facts.push(`ציון ממוצע ${fmtScore(card.avgScore)}/10`)
  if (card.count > 0) facts.push(`${card.count} ${subject === 'circle' ? 'מפגשים' : 'שיחות'} מנותחות`)
  if (card.lastDate) facts.push(`שיחה מנותחת אחרונה ${dayLabel(card.lastDate)}`)
  if (moving) facts.push(`ממוצע אחרון ${formatSentiment(card.recentAvg)} · קודם ${formatSentiment(card.olderAvg)}`)

  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <Text style={styles.name} numberOfLines={1}>{card.name}</Text>
        <View style={[styles.pill, { backgroundColor: pill.bg, borderColor: pill.border }]}>
          <Text style={[styles.pillText, { color: pill.fg }]}>{pillText}</Text>
        </View>
        <View style={styles.spacer} />
        {canOpen ? (
          <Pressable onPress={onOpen} style={styles.linkBtn} accessibilityRole="button" hitSlop={8}>
            <Text style={styles.link}>פתח כרטיס</Text>
          </Pressable>
        ) : null}
      </View>

      {attention ? (
        <View style={styles.attention}>
          {flagged && attention.reasons.length > 0 ? (
            <View style={styles.wrapRow}>
              {attention.reasons.map((r) => (
                <View key={r} style={[styles.pill, { backgroundColor: PILL.cooling.bg, borderColor: PILL.cooling.border }]}>
                  <Text style={[styles.pillText, { color: PILL.cooling.fg }]}>{ATTENTION_REASON_LABELS[r] ?? r}</Text>
                </View>
              ))}
            </View>
          ) : null}
          {attention.lastContact ? (
            <Text style={styles.faint}>
              קשר אחרון {dayLabel(attention.lastContact.date)} · {CONTACT_CHANNEL_LABELS[attention.lastContact.channel] ?? attention.lastContact.channel}
            </Text>
          ) : null}
          {attention.last1on1Date ? <Text style={styles.faint}>1:1 אחרון {dayLabel(attention.last1on1Date)}</Text> : null}
          {attention.suppressed === 'scheduled' && attention.next1on1Date ? (
            <Text style={styles.good}>1:1 קבוע ל־{dayLabel(attention.next1on1Date)}</Text>
          ) : null}
          {attention.suppressed === 'acknowledged' ? <Text style={styles.faint}>סימנת שראית · יחזור אחרי פגישה חדשה</Text> : null}
          {flagged && attention.suppressed !== 'scheduled' ? (
            <View style={styles.wrapRow}>
              <Pressable onPress={schedule} style={styles.primaryBtn} accessibilityRole="link">
                <Text style={styles.primaryText}>קבע 1:1</Text>
              </Pressable>
              <Pressable
                onPress={() => void sendAck(attention.suppressed !== 'acknowledged')}
                disabled={ackBusy}
                style={[styles.secondaryBtn, ackBusy && styles.disabled]}
                accessibilityRole="button"
              >
                <Text style={styles.secondaryText}>{attention.suppressed === 'acknowledged' ? 'החזר לרשימה' : 'ראיתי'}</Text>
              </Pressable>
            </View>
          ) : null}
          {ackError ? <Text style={styles.error}>לא הצלחנו לשמור. נסה שוב.</Text> : null}
        </View>
      ) : null}

      {bars.length > 0 ? (
        <View style={styles.chart}>
          <View style={styles.zero} />
          {bars.map((p) => {
            const h = Math.max(3, Math.min(1, Math.abs(p.sentiment)) * 28)
            const up = p.sentiment >= 0
            return <View key={p.meetingId} style={styles.slot}><View style={[styles.bar, { height: h, backgroundColor: up ? colors.success : '#facc15' }, up ? { bottom: 32 } : { top: 32 }]} /></View>
          })}
        </View>
      ) : null}
      {facts.length > 0 ? <Text style={styles.faint}>{facts.join('  ·  ')}</Text> : null}
      {card.note && !writing ? (
        <Text style={styles.note}><Text style={styles.faint}>למה אני חושב כך{'\n'}</Text>{card.note}</Text>
      ) : null}
      {card.dataReason ? <Text style={styles.reason}>{card.dataReason}</Text> : null}
      {card.latestMood || card.latestInsight ? (
        <View style={styles.insight}>
          {card.latestMood ? <Text style={styles.insightText}><Text style={styles.faint}>אווירה: </Text>{card.latestMood}</Text> : null}
          {card.latestInsight ? <Text style={styles.insightText}><Text style={styles.faint}>תובנה: </Text>{card.latestInsight}</Text> : null}
        </View>
      ) : null}
      {card.timeline.slice(0, 3).map((p) => (
        <Text key={p.meetingId} style={styles.meeting} numberOfLines={1}>
          {dayLabel(p.date)} · {p.title}{p.score != null ? ` · ${p.score}/10` : ''} · {formatSentiment(p.sentiment)}
        </Text>
      ))}
      {writing ? (
        <View style={styles.edit}>
          <TextInput
            value={draft}
            onChangeText={(t) => { setDraft(t); setSaved(false); setError(null) }}
            placeholder="במשפט אחד, מה השתנה"
            placeholderTextColor={colors.textFaint}
            style={styles.input}
            textAlign="right"
            maxLength={280}
            accessibilityLabel="למה אני חושב כך"
          />
          <View style={styles.wrapRow}>
            <Pressable disabled={busy} onPress={() => void submit(draft)} style={[styles.primaryBtn, busy && styles.disabled]} accessibilityRole="button">
              <Text style={styles.primaryText}>{busy ? 'שומר…' : 'שמור'}</Text>
            </Pressable>
            <Pressable onPress={() => { setWriting(false); setDraft(card.note ?? ''); setError(null) }} style={styles.secondaryBtn} accessibilityRole="button">
              <Text style={styles.secondaryText}>ביטול</Text>
            </Pressable>
          </View>
        </View>
      ) : card.note ? (
        <View style={styles.row}>
          <Pressable onPress={() => { setWriting(true); setDraft(card.note ?? ''); setSaved(false) }} style={styles.linkBtn} accessibilityRole="button"><Text style={styles.link}>ערוך</Text></Pressable>
          <Pressable
            disabled={busy}
            style={styles.linkBtn}
            onPress={() => Alert.alert('נקה', `למחוק את הדעה שלך על ${card.name}?`, [
              { text: 'ביטול', style: 'cancel' },
              { text: 'מחק', style: 'destructive', onPress: () => void submit(null) },
            ])}
            accessibilityRole="button"
          >
            <Text style={styles.link}>נקה</Text>
          </Pressable>
        </View>
      ) : (
        <Pressable onPress={() => setWriting(true)} style={[styles.linkBtn, styles.linkBtnEnd]} accessibilityRole="button"><Text style={styles.link}>רשום את הדעה שלך</Text></Pressable>
      )}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {saved ? <Text style={styles.good}>נשמר</Text> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  content: { padding: 16, paddingBottom: 40 },
  subtitle: { color: colors.textMuted, fontSize: 13, lineHeight: 19, textAlign: 'right', writingDirection: 'rtl', marginBottom: 12 },
  errorBox: { gap: 8, marginBottom: 12 },
  summary: {
    backgroundColor: colors.surfaceCard,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.card,
    padding: 12,
    gap: 10,
    marginBottom: 12,
  },
  stats: { flexDirection: 'row-reverse', flexWrap: 'wrap', columnGap: 14, rowGap: 4 },
  stat: { color: colors.textMuted, fontSize: 12, writingDirection: 'rtl' },
  statDim: { color: colors.textFaint },
  statNum: { color: colors.text, fontWeight: '700' },
  allClear: { marginBottom: 12 },
  section: { marginBottom: 16 },
  sectionToggle: { minHeight: 44, justifyContent: 'center' },
  sectionStatic: { marginBottom: 8 },
  sectionTitle: { color: colors.textFaint, fontSize: 12, fontWeight: '700', textAlign: 'right', writingDirection: 'rtl' },
  sectionCount: { fontWeight: '400' },
  card: { backgroundColor: colors.surfaceCard, borderWidth: 1, borderColor: colors.border, borderRadius: radius.card, padding: 12, marginBottom: 8, gap: 6 },
  row: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  wrapRow: { flexDirection: 'row-reverse', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  spacer: { flex: 1 },
  name: { color: colors.text, fontSize: 16, fontWeight: '700', flexShrink: 1, textAlign: 'right', writingDirection: 'rtl' },
  pill: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
  pillText: { fontSize: 11, fontWeight: '600', writingDirection: 'rtl' },
  linkBtn: { minHeight: 44, justifyContent: 'center' },
  linkBtnEnd: { alignSelf: 'flex-end' },
  link: { color: colors.accent, fontSize: 13, fontWeight: '600', writingDirection: 'rtl' },
  attention: { gap: 6 },
  chart: { height: 64, flexDirection: 'row', gap: 3 },
  zero: { position: 'absolute', left: 0, right: 0, top: 31, height: 1, backgroundColor: colors.border },
  slot: { flex: 1, position: 'relative' },
  bar: { position: 'absolute', left: 1, right: 1, borderRadius: 2 },
  faint: { color: colors.textFaint, fontSize: 12, lineHeight: 17, textAlign: 'right', writingDirection: 'rtl' },
  note: { color: colors.text, fontSize: 14, textAlign: 'right', writingDirection: 'rtl', lineHeight: 20 },
  reason: { color: colors.textMuted, fontSize: 13, textAlign: 'right', writingDirection: 'rtl', lineHeight: 18 },
  insight: { borderWidth: 1, borderColor: colors.navDivider, backgroundColor: colors.surface, borderRadius: radius.button, paddingHorizontal: 10, paddingVertical: 8, gap: 4 },
  insightText: { color: colors.textMuted, fontSize: 12, lineHeight: 18, textAlign: 'right', writingDirection: 'rtl' },
  meeting: { color: colors.text, fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  edit: { gap: 8 },
  input: { backgroundColor: colors.surfaceHover, borderWidth: 1, borderColor: colors.border, borderRadius: radius.input, color: colors.text, minHeight: 44, paddingHorizontal: 12, writingDirection: 'rtl' },
  primaryBtn: { minHeight: 44, borderRadius: radius.button, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  primaryText: { color: colors.bg, fontWeight: '700', fontSize: 14, writingDirection: 'rtl' },
  secondaryBtn: { minHeight: 44, borderRadius: radius.button, backgroundColor: colors.surfaceRaised, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  secondaryText: { color: colors.text, fontSize: 14, writingDirection: 'rtl' },
  disabled: { opacity: 0.5 },
  error: { color: colors.error, fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  good: { color: colors.success, fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
})
