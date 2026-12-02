import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker'
import { Text, TextInput } from './Text'
import { KeyboardSafe } from './KeyboardSafe'
import { useAuth } from '../lib/auth'
import { createTask } from '../lib/data'
import { fetchCommitmentTaskPrefill, type CommitmentTaskPrefill } from '../lib/data-secondary'
import { parseIsoDate, toIsoDate } from '../lib/secondary-format'
import { colors, PRIORITY_COLOR, PRIORITY_LABEL, radius } from '../lib/theme'

type Priority = 'high' | 'medium' | 'low'
const PRIORITIES: Priority[] = ['high', 'medium', 'low']

type Props = {
  /** The commitment being turned into a task; null keeps the sheet closed. */
  commitmentId: string | null
  title: string
  saveLabel: string
  /** Shown when the task was created but `link` failed, e.g. "המשימה נוצרה אבל ההתחייבות לא אושרה". */
  linkErrorPrefix: string
  onClose: () => void
  /** Ties the created task to the commitment (`commitments.accept` or `commitments.linkTask`). */
  link: (commitmentId: string, taskId: string) => Promise<void>
  onDone: (commitmentId: string, taskId: string) => void
}

function dateText(value: string): string {
  const d = parseIsoDate(value)
  return d ? d.toLocaleDateString('he-IL', { weekday: 'short', day: 'numeric', month: 'long' }) : value
}

/**
 * A commitment as an editable task: prefilled from `commitments.taskPrefill`, saved with
 * `tasks.create`, then linked by the caller. Mobile counterpart of the web's CommitmentTaskModal.
 */
export function CommitmentTaskSheet({ commitmentId, title, saveLabel, linkErrorPrefix, onClose, link, onDone }: Props) {
  const { token } = useAuth()
  const scrollRef = useRef<ScrollView>(null)
  const [prefill, setPrefill] = useState<CommitmentTaskPrefill | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [taskTitle, setTaskTitle] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [priority, setPriority] = useState<Priority>('medium')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Set once the task exists, so a retry after a failed link does not create a second task. */
  const [createdTaskId, setCreatedTaskId] = useState<string | null>(null)

  useEffect(() => {
    setPrefill(null)
    setLoadError(null)
    setError(null)
    setCreatedTaskId(null)
    setPickerOpen(false)
    setSaving(false)
    setTaskTitle('')
    setDueDate('')
    setPriority('medium')
    if (!commitmentId || !token) return
    let cancelled = false
    fetchCommitmentTaskPrefill(token, commitmentId)
      .then((p) => {
        if (cancelled) return
        setPrefill(p)
        setTaskTitle(p.title)
        setDueDate(p.dueDate ? p.dueDate.slice(0, 10) : '')
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : 'טעינה נכשלה')
      })
    return () => {
      cancelled = true
    }
  }, [commitmentId, token])

  const onPickDate = (event: DateTimePickerEvent, picked?: Date) => {
    if (Platform.OS !== 'ios') setPickerOpen(false)
    if (event.type === 'dismissed' || !picked) return
    setDueDate(toIsoDate(picked))
  }

  const save = async () => {
    if (!token || !commitmentId || !prefill || saving) return
    const trimmed = taskTitle.trim()
    if (!trimmed) {
      setError('חסרה כותרת למשימה')
      return
    }
    setSaving(true)
    setError(null)
    let taskId = createdTaskId
    try {
      if (!taskId) {
        const created = await createTask(token, {
          title: trimmed,
          dueDate: dueDate || null,
          priority,
          status: 'not_started',
          meetingId: prefill.meetingId,
          projectId: prefill.projectId,
          // Omitted when the commitment is mine: the server then assigns the task to the owner.
          ...(prefill.assigneeId ? { assigneeId: prefill.assigneeId } : {}),
        })
        taskId = created.id
        setCreatedTaskId(taskId)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'יצירת המשימה נכשלה')
      setSaving(false)
      return
    }
    try {
      await link(commitmentId, taskId)
    } catch (err) {
      setError(`${linkErrorPrefix}: ${err instanceof Error ? err.message : 'שגיאה'}`)
      setSaving(false)
      return
    }
    setSaving(false)
    onDone(commitmentId, taskId)
  }

  const explanations = prefill
    ? (['assigneeId', 'projectId', 'meetingId'] as const).map((k) => prefill.explanations[k]).filter(Boolean)
    : []

  return (
    <Modal visible={commitmentId != null} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardSafe style={styles.fill} scrollRef={scrollRef}>
        <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="סגור">
          <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
            <View style={styles.handle} />
            <View style={styles.header}>
              <Text style={styles.title}>{title}</Text>
              <Pressable onPress={onClose} hitSlop={12} style={styles.closeBtn} accessibilityRole="button" accessibilityLabel="סגור">
                <Text style={styles.closeText}>×</Text>
              </Pressable>
            </View>

            {loadError ? (
              <Text style={styles.error}>{loadError}</Text>
            ) : !prefill ? (
              <ActivityIndicator color={colors.accent} style={styles.loader} />
            ) : (
              <ScrollView ref={scrollRef} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
                <Text style={styles.label}>כותרת</Text>
                <TextInput
                  value={taskTitle}
                  onChangeText={(t) => {
                    setTaskTitle(t)
                    setError(null)
                  }}
                  editable={!createdTaskId}
                  multiline
                  style={styles.input}
                  textAlign="right"
                  placeholder="מה צריך לקרות"
                  placeholderTextColor={colors.textFaint}
                  accessibilityLabel="כותרת המשימה"
                />

                <Text style={styles.label}>תאריך יעד</Text>
                <View style={styles.row}>
                  <Pressable
                    onPress={() => setPickerOpen(true)}
                    disabled={!!createdTaskId}
                    style={[styles.input, styles.dateBtn]}
                    accessibilityRole="button"
                    accessibilityLabel={dueDate ? `תאריך יעד ${dateText(dueDate)}` : 'בחר תאריך יעד'}
                  >
                    <Text style={[styles.dateText, !dueDate && styles.placeholder]}>
                      {dueDate ? dateText(dueDate) : 'בחר תאריך'}
                    </Text>
                  </Pressable>
                  {dueDate && !createdTaskId ? (
                    <Pressable onPress={() => setDueDate('')} style={styles.ghostBtn} accessibilityRole="button">
                      <Text style={styles.ghostText}>נקה תאריך</Text>
                    </Pressable>
                  ) : null}
                </View>
                {prefill.explanations.dueDate && dueDate === (prefill.dueDate ?? '').slice(0, 10) && dueDate ? (
                  <Text style={styles.hint}>{prefill.explanations.dueDate}</Text>
                ) : null}
                {pickerOpen ? (
                  <DateTimePicker
                    value={parseIsoDate(dueDate) ?? new Date()}
                    mode="date"
                    display={Platform.OS === 'ios' ? 'inline' : 'default'}
                    onChange={onPickDate}
                    themeVariant="dark"
                  />
                ) : null}
                {pickerOpen && Platform.OS === 'ios' ? (
                  <Pressable onPress={() => setPickerOpen(false)} style={styles.ghostBtn} accessibilityRole="button">
                    <Text style={styles.ghostText}>סיום</Text>
                  </Pressable>
                ) : null}

                <Text style={styles.label}>עדיפות</Text>
                <View style={styles.row}>
                  {PRIORITIES.map((p) => {
                    const active = priority === p
                    const color = PRIORITY_COLOR[p] ?? colors.accent
                    return (
                      <Pressable
                        key={p}
                        onPress={() => setPriority(p)}
                        disabled={!!createdTaskId}
                        style={[styles.chip, active && { backgroundColor: color + '22', borderColor: color + '88' }]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                      >
                        <Text style={[styles.chipText, active && { color, fontWeight: '600' }]}>{PRIORITY_LABEL[p] ?? p}</Text>
                      </Pressable>
                    )
                  })}
                </View>

                {explanations.map((line) => (
                  <Text key={line} style={styles.hint}>{line}</Text>
                ))}
                {error ? <Text style={styles.error}>{error}</Text> : null}

                <Pressable
                  onPress={() => void save()}
                  disabled={saving}
                  style={[styles.saveBtn, saving && styles.disabled]}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: saving, busy: saving }}
                >
                  <Text style={styles.saveText}>{saving ? 'שומר…' : createdTaskId ? 'נסה שוב' : saveLabel}</Text>
                </Pressable>
              </ScrollView>
            )}
          </Pressable>
        </Pressable>
      </KeyboardSafe>
    </Modal>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    borderWidth: 1,
    borderColor: colors.border,
    maxHeight: '90%',
    paddingBottom: 16,
  },
  handle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border, marginTop: 10 },
  header: { flexDirection: 'row-reverse', alignItems: 'center', paddingHorizontal: 16, paddingTop: 8, gap: 8 },
  title: { flex: 1, color: colors.text, fontSize: 18, fontWeight: '700', textAlign: 'right', writingDirection: 'rtl' },
  closeBtn: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  closeText: { color: colors.textMuted, fontSize: 28, lineHeight: 32 },
  loader: { marginVertical: 32 },
  body: { paddingHorizontal: 16, paddingBottom: 8, gap: 8 },
  label: { color: colors.textFaint, fontSize: 12, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl', marginTop: 6 },
  input: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    color: colors.text,
    fontSize: 15,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    writingDirection: 'rtl',
  },
  row: { flexDirection: 'row-reverse', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  dateBtn: { flex: 1, justifyContent: 'center' },
  dateText: { color: colors.text, fontSize: 15, textAlign: 'right', writingDirection: 'rtl' },
  placeholder: { color: colors.textFaint },
  ghostBtn: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center' },
  ghostText: { color: colors.accent, fontSize: 13, fontWeight: '600', writingDirection: 'rtl' },
  chip: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
  },
  chipText: { color: colors.textNav, fontSize: 13, writingDirection: 'rtl' },
  hint: { color: colors.textFaint, fontSize: 12, lineHeight: 17, textAlign: 'right', writingDirection: 'rtl' },
  error: { color: colors.error, fontSize: 13, textAlign: 'right', writingDirection: 'rtl', paddingHorizontal: 16, paddingVertical: 8 },
  saveBtn: {
    minHeight: 48,
    borderRadius: radius.button,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
  },
  saveText: { color: colors.bg, fontSize: 15, fontWeight: '700', writingDirection: 'rtl' },
  disabled: { opacity: 0.5 },
})
