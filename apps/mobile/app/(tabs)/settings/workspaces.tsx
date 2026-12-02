import { useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { FilterChips } from '../../../components/FilterChips'
import { Field, FormModal, SelectButton } from '../../../components/SheetForm'
import { useBringFocusedFieldIntoView } from '../../../components/KeyboardSafe'
import { OptionPickerSheet } from '../../../components/OptionPickerSheet'
import { Text, TextInput } from '../../../components/Text'
import { useAuth } from '../../../lib/auth'
import { createWorkspace, deleteWorkspace } from '../../../lib/data'
import {
  fetchWorkspaceById,
  fetchWorkspacesFull,
  saveWorkspace,
  type WorkspaceFull,
} from '../../../lib/data-settings'
import {
  groupWorlds,
  parentOptions,
  WORKSPACE_COLORS,
  WORKSPACE_KIND_OPTIONS,
  workspaceKindLabel,
  type WorkspaceKind,
} from '../../../lib/settings-format'
import { colors, radius } from '../../../lib/theme'

const DEFAULT_COLOR = '#2dd4bf'
const NO_KIND = '__none__'

function rowSubtitle(ws: WorkspaceFull, parentName?: string): string {
  const parts: string[] = []
  if (parentName) parts.push(`סביבת עבודה בתוך ${parentName}`)
  const kind = workspaceKindLabel(ws.kind)
  if (kind) parts.push(kind)
  const linked = ws.notionDatabases?.length ?? 0
  parts.push(linked > 0 ? `🔗 ${linked} מקושרים` : 'אין קישור Notion')
  return parts.join(' · ')
}

export default function WorkspacesSettingsScreen() {
  const { token } = useAuth()
  const [rows, setRows] = useState<WorkspaceFull[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [newName, setNewName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const hasLoadedOnce = useRef(false)
  const scrollRef = useRef<ScrollView>(null)
  useBringFocusedFieldIntoView(scrollRef)

  const load = useCallback(async () => {
    if (!token) return
    if (!hasLoadedOnce.current) setLoading(true)
    setError(null)
    try {
      setRows(await fetchWorkspacesFull(token))
      hasLoadedOnce.current = true
    } catch (err) {
      setError(err instanceof Error ? err.message : 'טעינה נכשלה')
    } finally {
      setLoading(false)
    }
  }, [token])

  useFocusEffect(
    useCallback(() => {
      if (!token) return
      void load()
    }, [token, load]),
  )

  const onCreate = async () => {
    const name = newName.trim()
    if (!token || !name || busy) return
    setBusy(true)
    setError(null)
    try {
      await createWorkspace(token, { name })
      setNewName('')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'יצירה נכשלה')
    } finally {
      setBusy(false)
    }
  }

  const groups = useMemo(() => groupWorlds(rows), [rows])

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    )
  }

  const renderRow = (ws: WorkspaceFull, parentName?: string) => (
    <Pressable
      key={ws.id}
      style={({ pressed }) => [styles.row, parentName ? styles.childRow : null, pressed && styles.pressed]}
      onPress={() => setEditingId(ws.id)}
      accessibilityRole="button"
      accessibilityLabel={`ערוך את ${ws.name}`}
    >
      <View style={[styles.dot, { backgroundColor: ws.color ?? DEFAULT_COLOR }]} />
      <View style={styles.rowText}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {ws.name}
        </Text>
        <Text style={styles.rowSub} numberOfLines={2}>
          {rowSubtitle(ws, parentName)}
        </Text>
      </View>
      <Text style={styles.chevron}>‹</Text>
    </Pressable>
  )

  return (
    <>
      <ScrollView
        ref={scrollRef}
        style={styles.flex}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.intro}>
          כל עולם הוא חלק מהחיים — DAZ, Dragontail, Alpir Consulting או פרטי. סביבת עבודה יושבת בתוך עולם.
        </Text>
        {error ? (
          <Text style={styles.error} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}

        <View style={styles.group}>
          {groups.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyTitle}>אין עולמות</Text>
              <Text style={styles.empty}>הוסף עולם ראשון כדי לשייך אליו משימות, פגישות ואנשים.</Text>
            </View>
          ) : (
            groups.map(({ world, children }) => (
              <View key={world.id}>
                {renderRow(world)}
                {children.map((child) => renderRow(child, world.name))}
              </View>
            ))
          )}
        </View>

        <View style={styles.createRow}>
          <TextInput
            style={styles.input}
            value={newName}
            onChangeText={setNewName}
            placeholder="שם עולם חדש"
            placeholderTextColor={colors.textFaint}
            textAlign="right"
            editable={!busy}
            onSubmitEditing={() => void onCreate()}
            returnKeyType="done"
          />
          <Pressable
            style={[styles.addBtn, (!newName.trim() || busy) && styles.addBtnDisabled]}
            onPress={() => void onCreate()}
            disabled={!newName.trim() || busy}
            accessibilityRole="button"
            accessibilityLabel="הוסף עולם חדש"
          >
            <Text style={styles.addBtnText}>+ עולם חדש</Text>
          </Pressable>
        </View>
        <Text style={styles.hint}>לחיצה על עולם פותחת עריכה: שם, צבע, סוג, תיאור ושיוך.</Text>
      </ScrollView>

      {editingId && token ? (
        <WorkspaceEditor
          key={editingId}
          token={token}
          workspaceId={editingId}
          all={rows}
          onClose={() => setEditingId(null)}
          onChanged={() => {
            setEditingId(null)
            void load()
          }}
        />
      ) : null}
    </>
  )
}

type FormState = { name: string; color: string; kind: WorkspaceKind | ''; description: string; parentId: string }

function formFrom(ws: WorkspaceFull): FormState {
  const kind = WORKSPACE_KIND_OPTIONS.find((o) => o.value === ws.kind)?.value ?? ''
  return {
    name: ws.name,
    color: ws.color ?? DEFAULT_COLOR,
    kind,
    description: ws.description ?? '',
    parentId: ws.parentId ?? '',
  }
}

/** "עריכת עולם" — the phone version of the web WorkspaceModal (without the Notion linking). */
function WorkspaceEditor({
  token,
  workspaceId,
  all,
  onClose,
  onChanged,
}: {
  token: string
  workspaceId: string
  all: WorkspaceFull[]
  onClose: () => void
  onChanged: () => void
}) {
  // The list row opens the form at once; `workspaces.getById` then replaces it with fresh values
  // unless the user already started typing.
  const listed = all.find((w) => w.id === workspaceId) ?? null
  const [original, setOriginal] = useState<WorkspaceFull | null>(listed)
  const [form, setForm] = useState<FormState | null>(listed ? formFrom(listed) : null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pickingParent, setPickingParent] = useState(false)
  const touched = useRef(false)
  const scrollRef = useRef<ScrollView>(null)

  useEffect(() => {
    let alive = true
    fetchWorkspaceById(token, workspaceId)
      .then((fresh) => {
        if (!alive) return
        if (!fresh) {
          if (!listed) setError('העולם לא נמצא')
          return
        }
        setOriginal(fresh)
        if (!touched.current) setForm(formFrom(fresh))
      })
      .catch((err) => {
        if (alive && !listed) setError(err instanceof Error ? err.message : 'טעינה נכשלה')
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `listed` is only the instant placeholder
  }, [token, workspaceId])

  const patch = (next: Partial<FormState>) => {
    touched.current = true
    setForm((prev) => (prev ? { ...prev, ...next } : prev))
  }

  const parents = useMemo(() => parentOptions(all, workspaceId), [all, workspaceId])
  const parentName = form?.parentId ? (all.find((w) => w.id === form.parentId)?.name ?? null) : null
  const colorChoices = form && !WORKSPACE_COLORS.includes(form.color) ? [form.color, ...WORKSPACE_COLORS] : WORKSPACE_COLORS

  const save = async () => {
    if (!form || !original || saving) return
    const name = form.name.trim()
    if (!name) {
      setError('יש להזין שם')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const nextParent = form.parentId || null
      await saveWorkspace(token, {
        id: workspaceId,
        name,
        color: form.color,
        kind: form.kind || null,
        description: form.description.trim() || null,
        // Only sent when it changed: the server re-validates the hierarchy whenever the key is present.
        ...(nextParent !== (original.parentId ?? null) ? { parentId: nextParent } : {}),
      })
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'השמירה נכשלה')
    } finally {
      setSaving(false)
    }
  }

  const confirmDelete = () => {
    if (!original) return
    Alert.alert(`למחוק את העולם "${original.name}"?`, 'המשימות יישארו אך יאבדו את השיוך.', [
      { text: 'ביטול', style: 'cancel' },
      {
        text: 'מחק',
        style: 'destructive',
        onPress: async () => {
          setSaving(true)
          setError(null)
          try {
            await deleteWorkspace(token, workspaceId)
            onChanged()
          } catch (err) {
            setError(err instanceof Error ? err.message : 'מחיקה נכשלה')
          } finally {
            setSaving(false)
          }
        },
      },
    ])
  }

  return (
    <FormModal
      visible
      title="עריכת עולם"
      onClose={onClose}
      scrollRef={scrollRef}
      footer={
        <>
          {error ? (
            <Text style={styles.errorRight} accessibilityRole="alert">
              {error}
            </Text>
          ) : null}
          <View style={styles.footerRow}>
            <Pressable
              style={[styles.saveBtn, (saving || !form) && styles.addBtnDisabled]}
              disabled={saving || !form}
              onPress={() => void save()}
              accessibilityRole="button"
            >
              <Text style={styles.addBtnText}>{saving ? 'שומר...' : 'שמור'}</Text>
            </Pressable>
            <Pressable
              style={[styles.dangerBtn, (saving || !original) && styles.addBtnDisabled]}
              disabled={saving || !original}
              onPress={confirmDelete}
              accessibilityRole="button"
              accessibilityLabel={original ? `מחק את ${original.name}` : 'מחק'}
            >
              <Text style={styles.dangerBtnText}>מחק</Text>
            </Pressable>
          </View>
        </>
      }
    >
      {!form ? (
        error ? null : (
          <ActivityIndicator color={colors.accent} />
        )
      ) : (
        <>
          <Field label="שם העולם">
            <TextInput
              style={styles.fieldInput}
              value={form.name}
              onChangeText={(name) => patch({ name })}
              placeholder="לדוגמה: Dragontail"
              placeholderTextColor={colors.textFaint}
              textAlign="right"
            />
          </Field>

          <Field label="בתוך עולם">
            <SelectButton
              value={parentName ?? 'זה עולם בפני עצמו'}
              onPress={() => setPickingParent(true)}
              disabled={parents.length === 0 && !form.parentId}
              accessibilityLabel="בחר עולם אב"
            />
            <Text style={styles.hint}>
              {parents.length === 0 && !form.parentId
                ? 'לעולם הזה יש סביבות עבודה משלו, או שאין עולם אחר — אי אפשר לשים אותו מתחת לעולם אחר.'
                : 'ריק = עולם. בחירה = סביבת עבודה בתוך העולם, עם מסדי המשימות שלה'}
            </Text>
          </Field>

          <Field label="סוג העולם">
            <View style={styles.bleed}>
              <FilterChips
                items={[
                  { key: NO_KIND, label: '— לא הוגדר —' },
                  ...WORKSPACE_KIND_OPTIONS.map((o) => ({ key: o.value, label: o.label })),
                ]}
                selectedKey={form.kind || NO_KIND}
                onSelect={(key) => patch({ kind: key === NO_KIND ? '' : (key as WorkspaceKind) })}
              />
            </View>
            <Text style={styles.hint}>עוזר ל-Hugo להבין את ההקשר — מעסיק, חברה שלך או החיים הפרטיים</Text>
          </Field>

          <Field label="תיאור קצר">
            <TextInput
              style={[styles.fieldInput, styles.textarea]}
              value={form.description}
              onChangeText={(description) => patch({ description })}
              placeholder="לדוגמה: סטארטאפ עם שני שותפים"
              placeholderTextColor={colors.textFaint}
              multiline
              textAlign="right"
              textAlignVertical="top"
            />
          </Field>

          <Field label="צבע">
            <View style={styles.colorRow}>
              {colorChoices.map((c) => (
                <Pressable
                  key={c}
                  onPress={() => patch({ color: c })}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: form.color === c }}
                  accessibilityLabel={`בחר צבע ${c}`}
                  style={styles.colorHit}
                >
                  <View style={[styles.colorSwatch, { backgroundColor: c }, form.color === c && styles.colorSwatchOn]} />
                </Pressable>
              ))}
            </View>
          </Field>

          <Text style={styles.hint}>קישור בסיסי נתונים של Notion לעולם נעשה מהאתר.</Text>
        </>
      )}

      <OptionPickerSheet
        visible={pickingParent}
        title="בתוך עולם"
        options={parents.map((w) => ({ id: w.id, label: w.name }))}
        selected={form?.parentId ? [form.parentId] : []}
        noneLabel="זה עולם בפני עצמו"
        emptyText="אין עולם אחר לשייך אליו"
        onChange={(ids) => patch({ parentId: ids[0] ?? '' })}
        onClose={() => setPickingParent(false)}
      />
    </FormModal>
  )
}

const rtl = { textAlign: 'right' as const, writingDirection: 'rtl' as const }

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 16, paddingBottom: 32, gap: 16 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  intro: { color: colors.textMuted, fontSize: 13, lineHeight: 19, ...rtl },
  group: {
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
  },
  row: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 12,
    minHeight: 60,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: colors.surfaceCard,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  childRow: { paddingRight: 34, backgroundColor: colors.surface },
  pressed: { opacity: 0.75 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { color: colors.text, fontSize: 16, fontWeight: '500', ...rtl },
  rowSub: { color: colors.textMuted, fontSize: 12, ...rtl },
  chevron: { color: colors.textMuted, fontSize: 22, paddingHorizontal: 4 },
  emptyBox: { padding: 24, gap: 6, alignItems: 'center' },
  emptyTitle: { color: colors.text, fontSize: 15, fontWeight: '600', writingDirection: 'rtl' },
  empty: { color: colors.textMuted, textAlign: 'center', writingDirection: 'rtl', fontSize: 13 },
  createRow: { flexDirection: 'row-reverse', gap: 8, alignItems: 'center' },
  input: {
    flex: 1,
    minHeight: 48,
    backgroundColor: colors.surfaceHover,
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
    color: colors.text,
    fontSize: 16,
  },
  fieldInput: {
    minHeight: 46,
    backgroundColor: colors.surfaceHover,
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 16,
  },
  textarea: { minHeight: 72 },
  addBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.button,
    paddingHorizontal: 16,
    minHeight: 48,
    justifyContent: 'center',
  },
  addBtnDisabled: { opacity: 0.4 },
  addBtnText: { color: colors.bg, fontWeight: '700', fontSize: 15, writingDirection: 'rtl' },
  footerRow: { flexDirection: 'row-reverse', gap: 8 },
  saveBtn: {
    flex: 1,
    backgroundColor: colors.accent,
    borderRadius: radius.button,
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerBtn: {
    backgroundColor: colors.danger,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
    borderRadius: radius.button,
    minHeight: 46,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerBtnText: { color: colors.dangerText, fontWeight: '600', fontSize: 15, writingDirection: 'rtl' },
  bleed: { marginHorizontal: -16 },
  colorRow: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 4 },
  colorHit: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  colorSwatch: { width: 28, height: 28, borderRadius: 14, borderWidth: 2, borderColor: 'transparent' },
  colorSwatchOn: { borderColor: colors.text },
  hint: { color: colors.textMuted, fontSize: 12, lineHeight: 18, ...rtl },
  error: { color: colors.error, textAlign: 'center', writingDirection: 'rtl' },
  errorRight: { color: colors.error, fontSize: 13, ...rtl },
})
