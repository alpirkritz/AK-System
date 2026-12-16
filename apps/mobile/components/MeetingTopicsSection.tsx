import { useCallback, useEffect, useState } from 'react'
import { Alert, Pressable, StyleSheet, View } from 'react-native'
import { Text, TextInput } from './Text'
import { colors } from '../lib/theme'
import { useAuth } from '../lib/auth'
import {
  convertTopicToTask,
  createTopic,
  deleteTopic,
  fetchMeetingTopics,
  fetchPersonTopics,
  setTopicStatus,
  type MobileMeetingTopics,
  type MobileTopic,
  type TopicAction,
  type TopicAnchorInput,
} from '../lib/data-topics'

type AnchorOption = { key: string; label: string; input: TopicAnchorInput }

function errorText(e: unknown): string {
  return e instanceof Error && e.message ? e.message : 'לא הצלחנו לשמור. נסו שוב.'
}

/** One topic. With `meetingId` it can be closed out against that meeting; without it, only dropped or deleted. */
function TopicRow({
  topic,
  meetingId,
  deferredHere,
  busy,
  onAction,
  onConvert,
  onDelete,
}: {
  topic: MobileTopic
  meetingId?: string
  deferredHere?: boolean
  busy: boolean
  onAction: (id: string, action: TopicAction) => void
  onConvert: (id: string) => void
  onDelete: (topic: MobileTopic) => void
}) {
  return (
    <View style={styles.topicRow}>
      {meetingId && !deferredHere ? (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: false }}
          accessibilityLabel={`סמן "${topic.body}" כנדון`}
          disabled={busy}
          onPress={() => onAction(topic.id, 'discussed')}
          style={styles.check}
          hitSlop={8}
        />
      ) : (
        <Text style={styles.bullet}>•</Text>
      )}
      <View style={styles.topicMain}>
        <Text style={styles.topicBody}>{topic.body}</Text>
        <View style={styles.tagRow}>
          {topic.anchor.kind === 'person' ? <Text style={styles.pill}>👤 {topic.anchor.label}</Text> : null}
          {topic.anchor.kind === 'series' ? <Text style={styles.pill}>🔁 {topic.anchor.label}</Text> : null}
          {topic.deferredCount >= 2 ? <Text style={styles.pill}>נדחה {topic.deferredCount} פעמים</Text> : null}
        </View>
        <View style={styles.actions}>
          {meetingId && deferredHere ? (
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => onAction(topic.id, 'reopen')} style={styles.ghostBtn}>
              <Text style={styles.link}>בטל דחייה</Text>
            </Pressable>
          ) : null}
          {meetingId && !deferredHere ? (
            <>
              <Pressable accessibilityRole="button" disabled={busy} onPress={() => onAction(topic.id, 'deferred')} style={styles.ghostBtn}>
                <Text style={styles.link}>דחה</Text>
              </Pressable>
              <Pressable accessibilityRole="button" disabled={busy} onPress={() => onConvert(topic.id)} style={styles.ghostBtn}>
                <Text style={styles.link}>למשימה</Text>
              </Pressable>
            </>
          ) : null}
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => onAction(topic.id, 'dropped')} style={styles.ghostBtn}>
            <Text style={styles.muted}>לא רלוונטי</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => onDelete(topic)} style={styles.ghostBtn}>
            <Text style={styles.danger}>מחק</Text>
          </Pressable>
        </View>
      </View>
    </View>
  )
}

function AddTopic({
  options,
  placeholder,
  onAdd,
  busy,
}: {
  options: AnchorOption[]
  placeholder: string
  onAdd: (body: string, input: TopicAnchorInput) => Promise<void>
  busy: boolean
}) {
  const [body, setBody] = useState('')
  const [anchorKey, setAnchorKey] = useState<string | null>(null)
  const selected = options.find((o) => o.key === anchorKey) ?? options[0]

  if (options.length === 0) {
    return <Text style={styles.muted}>כדי להוסיף נושא, הוסיפו משתתף לפגישה.</Text>
  }

  const submit = async () => {
    const text = body.trim()
    if (!text || busy || !selected) return
    await onAdd(text, selected.input)
    setBody('')
  }

  return (
    <View style={styles.addBox}>
      {options.length > 1 ? (
        <View style={styles.chips}>
          {options.map((o) => (
            <Pressable
              key={o.key}
              accessibilityRole="button"
              accessibilityState={{ selected: o.key === selected?.key }}
              onPress={() => setAnchorKey(o.key)}
              style={[styles.chip, o.key === selected?.key && styles.chipActive]}
            >
              <Text style={[styles.chipText, o.key === selected?.key && styles.chipTextActive]} numberOfLines={1}>{o.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View style={styles.inputRow}>
        <TextInput
          value={body}
          onChangeText={setBody}
          onSubmitEditing={() => void submit()}
          placeholder={placeholder}
          placeholderTextColor={colors.textMuted}
          accessibilityLabel="נושא חדש לדבר עליו"
          style={styles.input}
          textAlign="right"
          returnKeyType="done"
          submitBehavior="submit"
          maxLength={500}
        />
        <Pressable
          accessibilityRole="button"
          onPress={() => void submit()}
          disabled={!body.trim() || busy}
          style={[styles.primaryBtn, (!body.trim() || busy) && styles.disabled]}
        >
          <Text style={styles.primaryText}>הוסף</Text>
        </Pressable>
      </View>
    </View>
  )
}

function confirmDelete(topic: MobileTopic, onConfirm: () => void) {
  Alert.alert('למחוק את הנושא?', topic.body, [
    { text: 'ביטול', style: 'cancel' },
    { text: 'מחק', style: 'destructive', onPress: onConfirm },
  ])
}

/**
 * "לדבר על" on a meeting: the owner's private list of things to raise, drawn from this
 * meeting's series and its attendees. On a recurring meeting a topic written here is for
 * its next occurrence (the server finds or builds the series).
 */
export function MeetingTopicsSection({
  meetingId,
  meetingTitle,
  attendees,
}: {
  meetingId: string
  meetingTitle: string
  attendees: { id: string; name: string }[]
}) {
  const { token } = useAuth()
  const [data, setData] = useState<MobileMeetingTopics | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showHandled, setShowHandled] = useState(false)

  const load = useCallback(async () => {
    if (!token) return
    setData(await fetchMeetingTopics(token, meetingId))
  }, [token, meetingId])

  useEffect(() => {
    void load().catch(() => setData(null))
  }, [load])

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      await load()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  if (!token || !data) return null

  const options: AnchorOption[] = [
    ...(data.recurring
      ? [{ key: 'recurring', label: `פגישה חוזרת: ${meetingTitle}`, input: { meetingId } as TopicAnchorInput }]
      : []),
    ...attendees.map((a) => ({ key: `p:${a.id}`, label: a.name, input: { personId: a.id } as TopicAnchorInput })),
  ]

  const onAction = (id: string, action: TopicAction) =>
    void run(() => setTopicStatus(token, { id, action, ...(action === 'discussed' || action === 'deferred' ? { meetingId } : {}) }))
  const onConvert = (id: string) => void run(() => convertTopicToTask(token, { id, meetingId }))
  const onDelete = (t: MobileTopic) => confirmDelete(t, () => void run(() => deleteTopic(token, t.id)))
  const count = data.open.length + data.pending.length

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Text style={styles.title}>לדבר על</Text>
        {count > 0 ? <Text style={styles.pill}>{count}</Text> : null}
      </View>

      {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}

      {data.open.map((t) => (
        <TopicRow key={t.id} topic={t} meetingId={meetingId} busy={busy} onAction={onAction} onConvert={onConvert} onDelete={onDelete} />
      ))}

      {data.deferred.length > 0 ? (
        <View style={styles.group}>
          <Text style={styles.muted}>נדחו לפגישה הבאה</Text>
          {data.deferred.map((t) => (
            <TopicRow key={t.id} topic={t} meetingId={meetingId} deferredHere busy={busy} onAction={onAction} onConvert={onConvert} onDelete={onDelete} />
          ))}
        </View>
      ) : null}

      {data.pending.length > 0 ? (
        <View style={styles.group}>
          <Text style={styles.muted}>ממתינים לפגישה הבאה</Text>
          {data.pending.map((t) => (
            <TopicRow key={t.id} topic={t} busy={busy} onAction={onAction} onConvert={onConvert} onDelete={onDelete} />
          ))}
        </View>
      ) : null}

      <AddTopic
        options={options}
        placeholder={data.upcoming ? 'מה רוצים להעלות בפגישה?' : 'מה להעלות בפגישה הבאה?'}
        busy={busy}
        onAdd={(body, input) => run(() => createTopic(token, { body, ...input }))}
      />

      {data.handled.length > 0 ? (
        <View style={styles.group}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: showHandled }} onPress={() => setShowHandled((v) => !v)} style={styles.ghostBtn}>
            <Text style={styles.link}>טופלו בפגישה ({data.handled.length})</Text>
          </Pressable>
          {showHandled
            ? data.handled.map((t) => (
                <Text key={t.id} style={[styles.handled, t.status === 'dropped' && styles.struck]}>
                  {t.status === 'converted' ? '→ ' : t.status === 'dropped' ? '× ' : '✓ '}
                  {t.body}
                </Text>
              ))
            : null}
        </View>
      ) : null}
    </View>
  )
}

/** Open topics for one person, with a quick add, on the person screen. */
export function PersonTopicsSection({ personId, personName }: { personId: string; personName: string }) {
  const { token } = useAuth()
  const [topics, setTopics] = useState<MobileTopic[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!token) return
    setTopics(await fetchPersonTopics(token, personId))
  }, [token, personId])

  useEffect(() => {
    void load().catch(() => setTopics(null))
  }, [load])

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      await load()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  if (!token || !topics) return null

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Text style={styles.title}>לדבר על בפגישה הבאה</Text>
        {topics.length > 0 ? <Text style={styles.pill}>{topics.length}</Text> : null}
      </View>
      {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
      {topics.map((t) => (
        <TopicRow
          key={t.id}
          topic={{ ...t, anchor: { ...t.anchor, kind: 'series' } }}
          busy={busy}
          onAction={(id, action) => void run(() => setTopicStatus(token, { id, action }))}
          onConvert={() => undefined}
          onDelete={(x) => confirmDelete(x, () => void run(() => deleteTopic(token, x.id)))}
        />
      ))}
      <AddTopic
        options={[{ key: 'person', label: personName, input: { personId } }]}
        placeholder={`מה להעלות עם ${personName}?`}
        busy={busy}
        onAdd={(body, input) => run(() => createTopic(token, { body, ...input }))}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    marginTop: 16,
    backgroundColor: colors.surfaceCard,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  header: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  title: { color: colors.textMuted, fontSize: 13, fontWeight: '600', writingDirection: 'rtl' },
  pill: {
    color: colors.text,
    fontSize: 12,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  muted: { color: colors.textMuted, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
  error: { color: colors.error, fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  group: { gap: 8 },
  topicRow: { flexDirection: 'row-reverse', alignItems: 'flex-start', gap: 10 },
  check: { width: 22, height: 22, marginTop: 1, borderRadius: 6, borderWidth: 2, borderColor: colors.accent },
  bullet: { width: 22, color: colors.textMuted, textAlign: 'center' },
  topicMain: { flex: 1, gap: 4 },
  topicBody: { color: colors.text, fontSize: 15, lineHeight: 21, textAlign: 'right', writingDirection: 'rtl' },
  tagRow: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 6 },
  actions: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 4 },
  ghostBtn: { minHeight: 36, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' },
  link: { color: colors.accent, fontSize: 13, writingDirection: 'rtl' },
  danger: { color: colors.coral, fontSize: 13, writingDirection: 'rtl' },
  addBox: { gap: 8 },
  chips: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 6 },
  chip: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
    maxWidth: '100%',
  },
  chipActive: { borderColor: colors.accent, backgroundColor: colors.surfaceRaised },
  chipText: { color: colors.textMuted, fontSize: 12, writingDirection: 'rtl' },
  chipTextActive: { color: colors.text },
  inputRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  input: {
    flex: 1,
    minHeight: 44,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceHover,
    color: colors.text,
    paddingHorizontal: 12,
    fontSize: 15,
  },
  primaryBtn: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 8,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryText: { color: colors.bg, fontSize: 15, fontWeight: '600', writingDirection: 'rtl' },
  disabled: { opacity: 0.4 },
  handled: { color: colors.textMuted, fontSize: 14, textAlign: 'right', writingDirection: 'rtl' },
  struck: { textDecorationLine: 'line-through' },
})
