import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native'
import { Text, TextInput } from './Text'
import { KeyboardSafe } from './KeyboardSafe'
import { colors, PRIORITY_COLOR, PRIORITY_LABEL } from '../lib/theme'
import { useState, useEffect, useRef } from 'react'
import { OptionPickerSheet } from './OptionPickerSheet'
import { useAuth } from '../lib/auth'
import { createTask, fetchPeople, fetchSelfPerson, type MobilePerson } from '../lib/data'
import { linkActionItemTasks } from '../lib/data-meetings'
import {
  derivePriorityFromContext,
  matchTaskAssigneeId,
  pendingActionItems,
} from '../lib/meeting-form'

type ActionItem = {
  content: string
  owner?: string
  taskId?: string
  dismissed?: boolean
}

interface BatchTaskItem {
  /** Position of the action item in the analysis — what `linkActionItemTasks` needs. */
  index: number
  title: string
  priority: 'high' | 'medium' | 'low'
  /** null = "ללא אחראי". */
  assigneeId: string | null
  dueDate: string
  included: boolean
}

type Props = {
  visible: boolean
  onClose: () => void
  analysisId: string
  actionItems: ActionItem[]
  meetingId: string
  meetingDate?: string
  projectId?: string | null
  onSaved?: () => void
}

export function BatchTaskModal({
  visible,
  onClose,
  analysisId,
  actionItems,
  meetingId,
  meetingDate,
  projectId,
  onSaved,
}: Props) {
  const { token } = useAuth()
  const [items, setItems] = useState<BatchTaskItem[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [people, setPeople] = useState<MobilePerson[]>([])
  const [selfId, setSelfId] = useState<string | null>(null)
  /** Row whose assignee picker is open. */
  const [pickerRow, setPickerRow] = useState<number | null>(null)
  /** Tasks already created whose link back to the action item has not been saved yet. */
  const pendingLinks = useRef<Array<{ actionItemIndex: number; taskId: string }>>([])
  const [unlinkedCount, setUnlinkedCount] = useState(0)

  // Initialize items from the action items that have no task yet (dismissed ones stay out).
  useEffect(() => {
    if (!visible) return
    setError(null)
    setPickerRow(null)
    setItems(
      pendingActionItems(actionItems)
        .filter((item) => !pendingLinks.current.some((link) => link.actionItemIndex === item.index))
        .map((item) => ({
        index: item.index,
        title: item.content,
        priority: derivePriorityFromContext(item.content),
        assigneeId: null,
        dueDate: meetingDate ?? '',
        included: true,
      }))
    )
  }, [visible, actionItems, meetingDate])

  // Contacts for the assignee picker; each item's owner is matched once they arrive.
  useEffect(() => {
    if (!visible || !token) return
    let cancelled = false
    void (async () => {
      try {
        const [contacts, self] = await Promise.all([
          fetchPeople(token),
          fetchSelfPerson(token).catch(() => null),
        ])
        if (cancelled) return
        const list = self && !contacts.some((p) => p.id === self.id) ? [self, ...contacts] : contacts
        setPeople(list)
        setSelfId(self?.id ?? null)
        setItems((prev) =>
          prev.map((item) =>
            item.assigneeId
              ? item
              : { ...item, assigneeId: matchTaskAssigneeId(actionItems[item.index]?.owner, list, self) },
          ),
        )
      } catch {
        // No contacts: tasks can still be created without an assignee.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [visible, token, actionItems])

  const personLabel = (personId: string | null) => {
    if (!personId) return 'ללא אחראי'
    if (personId === selfId) return 'אני'
    return people.find((p) => p.id === personId)?.name ?? 'ללא אחראי'
  }

  const updateItem = (index: number, updates: Partial<BatchTaskItem>) => {
    setItems((prev) => prev.map((item, i) => (i === index ? { ...item, ...updates } : item)))
  }

  const toggleIncluded = (index: number) => {
    setItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, included: !item.included } : item))
    )
  }

  const handleSave = async () => {
    if (!token) return
    const toCreate = items.filter((item) => item.included && item.title.trim())
    if (toCreate.length === 0 && pendingLinks.current.length === 0) {
      onClose()
      return
    }

    setSaving(true)
    setError(null)
    let createFailed = false
    const createdIndexes = new Set<number>()
    try {
      for (const item of toCreate) {
        const task = await createTask(token, {
          title: item.title.trim(),
          meetingId: meetingId || null,
          projectId: projectId || null,
          workspaceId: null,
          assigneeId: item.assigneeId,
          dueDate: item.dueDate || null,
          priority: item.priority,
          status: 'not_started',
        })
        // Remembered until linked, so a retry never creates the same task twice.
        pendingLinks.current.push({ actionItemIndex: item.index, taskId: task.id })
        createdIndexes.add(item.index)
      }
    } catch (err) {
      console.error('[BatchTaskModal] Save failed:', err)
      createFailed = true
    }
    if (createdIndexes.size > 0) {
      setItems((prev) => prev.filter((item) => !createdIndexes.has(item.index)))
    }

    // Link tasks to action items (web: meetings.linkActionItemTasks).
    let linkFailed = false
    if (pendingLinks.current.length > 0) {
      try {
        await linkActionItemTasks(token, analysisId, pendingLinks.current)
        pendingLinks.current = []
      } catch (err) {
        console.error('[BatchTaskModal] Link failed:', err)
        linkFailed = true
      }
    }
    setUnlinkedCount(pendingLinks.current.length)
    setSaving(false)

    if (createFailed || linkFailed) {
      setError(
        createFailed
          ? 'יצירת חלק מהמשימות נכשלה — אפשר לנסות שוב'
          : 'המשימות נוצרו, אבל הקישור לאקשן אייטמס נכשל — נסה שוב',
      )
      return
    }
    onSaved?.()
    onClose()
  }

  const includedCount = items.filter((item) => item.included).length
  const nothingToDo = includedCount === 0 && unlinkedCount === 0

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardSafe style={styles.modalFill}>
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable style={styles.card} onPress={(e) => e.stopPropagation()}>
          <Text style={styles.title}>צור משימות מאקשן אייטמס</Text>
          <Text style={styles.subtitle}>{items.length} פריטים</Text>
          {error ? <Text style={styles.errorText}>{error}</Text> : null}

          {items.length === 0 && unlinkedCount === 0 ? (
            <Text style={styles.emptyText}>כל האקשן אייטמס כבר הומרו למשימות</Text>
          ) : (
            <>
              <FlatList
                data={items}
                keyExtractor={(item) => String(item.index)}
                keyboardShouldPersistTaps="handled"
                style={styles.list}
                contentContainerStyle={styles.listContent}
                renderItem={({ item, index: idx }) => (
                  <View
                    style={[
                      styles.item,
                      item.included && styles.itemIncluded,
                    ]}
                  >
                    <View style={styles.itemHeader}>
                      <Pressable
                        onPress={() => toggleIncluded(idx)}
                        style={styles.checkbox}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: item.included }}
                      >
                        <View
                          style={[
                            styles.checkboxBox,
                            item.included && styles.checkboxBoxChecked,
                          ]}
                        >
                          {item.included && <Text style={styles.checkmark}>✓</Text>}
                        </View>
                      </Pressable>
                    </View>

                    <View style={styles.itemBody}>
                      <TextInput
                        value={item.title}
                        onChangeText={(text) => updateItem(idx, { title: text })}
                        placeholder="כותרת המשימה"
                        placeholderTextColor={colors.textMuted}
                        style={[styles.input, !item.included && styles.inputDisabled]}
                        editable={item.included}
                        multiline
                        textAlign="right"
                      />

                      <Text style={styles.label}>עדיפות</Text>
                      <View style={styles.priorities}>
                        {(['high', 'medium', 'low'] as const).map((p) => (
                          <Pressable
                            key={p}
                            onPress={() => updateItem(idx, { priority: p })}
                            disabled={!item.included}
                            style={[
                              styles.priorityChip,
                              item.priority === p && {
                                borderColor: PRIORITY_COLOR[p],
                                backgroundColor: PRIORITY_COLOR[p] + '22',
                              },
                              !item.included && styles.chipDisabled,
                            ]}
                          >
                            <Text
                              style={[
                                styles.priorityText,
                                item.priority === p && {
                                  color: PRIORITY_COLOR[p],
                                  fontWeight: '600',
                                },
                              ]}
                            >
                              {PRIORITY_LABEL[p]}
                            </Text>
                          </Pressable>
                        ))}
                      </View>

                      <Text style={styles.label}>אחראי</Text>
                      <Pressable
                        onPress={() => setPickerRow(idx)}
                        disabled={!item.included}
                        style={[styles.input, styles.assigneeField, !item.included && styles.inputDisabled]}
                        accessibilityRole="button"
                        accessibilityLabel={`אחראי ${personLabel(item.assigneeId)}`}
                      >
                        <Text style={[styles.assigneeText, !item.assigneeId && styles.assigneeTextMuted]}>
                          {personLabel(item.assigneeId)}
                        </Text>
                      </Pressable>

                      {item.dueDate ? (
                        <Text style={styles.dateText}>
                          תאריך יעד: {new Date(item.dueDate).toLocaleDateString('he-IL')}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                )}
              />

              <View style={styles.footer}>
                <Pressable
                  onPress={onClose}
                  disabled={saving}
                  style={styles.cancelButton}
                  accessibilityRole="button"
                >
                  <Text style={styles.cancelButtonText}>ביטול</Text>
                </Pressable>
                <Pressable
                  onPress={() => void handleSave()}
                  disabled={saving || nothingToDo}
                  style={[
                    styles.saveButton,
                    (saving || nothingToDo) && styles.saveButtonDisabled,
                  ]}
                  accessibilityRole="button"
                >
                  {saving ? (
                    <ActivityIndicator color={colors.bg} />
                  ) : (
                    <Text style={styles.saveButtonText}>
                      {includedCount === 0 && unlinkedCount > 0 ? 'נסה שוב' : `צור ${includedCount} משימות`}
                    </Text>
                  )}
                </Pressable>
              </View>
            </>
          )}
        </Pressable>
      </Pressable>
      </KeyboardSafe>
      {/* Inside this Modal so it stacks above it. */}
      <OptionPickerSheet
        visible={pickerRow !== null}
        title="אחראי"
        options={people.map((p) => ({
          id: p.id,
          label: p.id === selfId ? 'אני' : p.name,
          meta: p.company ?? null,
        }))}
        selected={pickerRow !== null && items[pickerRow]?.assigneeId ? [items[pickerRow]!.assigneeId!] : []}
        noneLabel="ללא אחראי"
        searchPlaceholder="התחל להקליד שם..."
        emptyText="לא נמצא איש קשר"
        onChange={(ids) => {
          if (pickerRow !== null) updateItem(pickerRow, { assigneeId: ids[0] ?? null })
        }}
        onClose={() => setPickerRow(null)}
      />
    </Modal>
  )
}

const styles = StyleSheet.create({
  modalFill: { flex: 1 },
  overlay: {
    flex: 1,
    backgroundColor: '#00000099',
    justifyContent: 'flex-end',
  },
  card: {
    backgroundColor: colors.surfaceCard,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    maxHeight: '90%',
  },
  title: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'right',
    writingDirection: 'rtl',
    marginBottom: 4,
  },
  subtitle: {
    color: colors.textMuted,
    fontSize: 14,
    textAlign: 'right',
    writingDirection: 'rtl',
    marginBottom: 16,
  },
  emptyText: {
    color: colors.textMuted,
    fontSize: 14,
    textAlign: 'center',
    writingDirection: 'rtl',
    paddingVertical: 32,
  },
  list: {
    maxHeight: '70%',
  },
  listContent: {
    gap: 12,
  },
  item: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 12,
  },
  itemIncluded: {
    borderColor: colors.accent + '55',
    backgroundColor: colors.accent + '11',
  },
  itemHeader: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    marginBottom: 8,
  },
  checkbox: {
    padding: 4,
  },
  checkboxBox: {
    width: 24,
    height: 24,
    borderWidth: 2,
    borderColor: colors.border,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxBoxChecked: {
    borderColor: colors.accent,
    backgroundColor: colors.accent,
  },
  checkmark: {
    color: colors.bg,
    fontSize: 16,
    fontWeight: '700',
  },
  itemBody: {
    gap: 8,
  },
  label: {
    color: colors.textMuted,
    fontSize: 12,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  input: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 15,
    writingDirection: 'rtl',
    minHeight: 44,
  },
  inputDisabled: {
    opacity: 0.5,
  },
  assigneeField: { justifyContent: 'center' },
  assigneeText: { color: colors.text, fontSize: 15, textAlign: 'right', writingDirection: 'rtl' },
  assigneeTextMuted: { color: colors.textMuted },
  errorText: {
    color: colors.error,
    fontSize: 13,
    textAlign: 'right',
    writingDirection: 'rtl',
    marginBottom: 8,
  },
  priorities: {
    flexDirection: 'row-reverse',
    gap: 8,
  },
  priorityChip: {
    minHeight: 32,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
  },
  chipDisabled: {
    opacity: 0.4,
  },
  priorityText: {
    color: colors.textMuted,
    fontSize: 13,
    writingDirection: 'rtl',
  },
  dateText: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  footer: {
    flexDirection: 'row-reverse',
    gap: 12,
    marginTop: 16,
  },
  cancelButton: {
    flex: 1,
    minHeight: 48,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelButtonText: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '600',
  },
  saveButton: {
    flex: 1,
    minHeight: 48,
    borderRadius: 8,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveButtonDisabled: {
    opacity: 0.45,
  },
  saveButtonText: {
    color: colors.bg,
    fontSize: 16,
    fontWeight: '700',
  },
})
