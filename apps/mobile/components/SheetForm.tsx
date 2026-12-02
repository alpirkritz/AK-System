import type { ReactNode, RefObject } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { KeyboardSafe } from './KeyboardSafe'
import { Text } from './Text'
import { colors, radius } from '../lib/theme'

/**
 * Shared form/sheet building blocks: the `fin` style set used by the finance sections, and the
 * keyboard-safe `FormModal` + `Field` + `SelectButton` used by every in-screen edit form.
 */
export const fin = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 48 },
  scrollPad: { padding: 16, paddingBottom: 32, gap: 12 },
  kpiRow: { flexDirection: 'row-reverse', gap: 10 },
  rowBetween: { flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowWrap: { flexDirection: 'row-reverse', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  sectionInline: { paddingHorizontal: 0, paddingTop: 0 },
  group: { borderRadius: radius.card, overflow: 'hidden', borderWidth: 1, borderColor: colors.border },
  label: { color: colors.textFaint, fontSize: 12, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl' },
  body: { color: colors.text, fontSize: 14, lineHeight: 20, textAlign: 'right', writingDirection: 'rtl' },
  bodyStrong: { color: colors.text, fontSize: 15, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl' },
  muted: { color: colors.textMuted, fontSize: 12, lineHeight: 18, textAlign: 'right', writingDirection: 'rtl' },
  error: { color: colors.error, fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  success: { color: colors.success, fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  warn: { color: colors.warning, fontSize: 13, lineHeight: 19, textAlign: 'right', writingDirection: 'rtl' },
  amount: { fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] },
  input: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 46,
    color: colors.text,
    fontSize: 16,
  },
  select: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    paddingHorizontal: 12,
    minHeight: 46,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  selectText: { color: colors.text, fontSize: 15, flex: 1, textAlign: 'right', writingDirection: 'rtl' },
  selectChevron: { color: colors.textFaint, fontSize: 14 },
  primaryBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.button,
    minHeight: 46,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { color: colors.bg, fontSize: 15, fontWeight: '700', writingDirection: 'rtl' },
  secondaryBtn: {
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.button,
    minHeight: 44,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: { color: colors.text, fontSize: 14, fontWeight: '600', writingDirection: 'rtl' },
  dangerBtn: {
    backgroundColor: colors.danger,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
    borderRadius: radius.button,
    minHeight: 44,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerBtnText: { color: colors.dangerText, fontSize: 14, fontWeight: '600', writingDirection: 'rtl' },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.75 },
  pill: {
    borderRadius: radius.pill,
    backgroundColor: colors.pill,
    paddingHorizontal: 10,
    paddingVertical: 3,
    alignSelf: 'flex-start',
  },
  pillText: { color: colors.textMuted, fontSize: 11, writingDirection: 'rtl' },
  stepBtn: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepText: { color: colors.text, fontSize: 20 },
  stepLabel: { color: colors.text, fontSize: 15, fontWeight: '600', minWidth: 120, textAlign: 'center', writingDirection: 'rtl' },
  banner: { borderRadius: radius.input, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10 },
  bannerOk: { borderColor: colors.success + '55', backgroundColor: colors.success + '14' },
  bannerBad: { borderColor: colors.coral + '55', backgroundColor: colors.coral + '14' },
  bannerWarn: { borderColor: colors.warning + '55', backgroundColor: colors.warning + '14' },
})

/** A status line tinted by outcome — the web's green / red result strip. Messages starting with "שגיאה" read as failures. */
export function ResultBanner({ text }: { text: string | null }) {
  if (!text) return null
  const bad = text.startsWith('שגיאה')
  return (
    <View style={[fin.banner, bad ? fin.bannerBad : fin.bannerOk]} accessibilityLiveRegion="polite">
      <Text style={bad ? fin.error : fin.success}>{text}</Text>
    </View>
  )
}

export function Field({ label, badge, children }: { label: string; badge?: boolean; children: ReactNode }) {
  return (
    <View style={ui.field}>
      <View style={ui.fieldLabelRow}>
        <Text style={fin.label}>{label}</Text>
        {badge ? <Text style={ui.aiBadge}>AI</Text> : null}
      </View>
      {children}
    </View>
  )
}

/** A tappable stand-in for the web `<select>`: shows the value, opens a picker sheet. */
export function SelectButton({
  value,
  placeholder,
  onPress,
  disabled,
  accessibilityLabel,
}: {
  value: string | null
  placeholder?: string
  onPress: () => void
  disabled?: boolean
  accessibilityLabel: string
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [fin.select, pressed && fin.pressed, disabled && fin.disabled]}
    >
      <Text style={[fin.selectText, !value && { color: colors.textFaint }]} numberOfLines={1}>
        {value || placeholder || 'בחר'}
      </Text>
      <Text style={fin.selectChevron}>▾</Text>
    </Pressable>
  )
}

/**
 * Bottom-sheet form shell inside a React Native Modal: keyboard-safe, scrollable body, a
 * sticky footer. The backdrop does not dismiss, so a stray tap never throws away typed data.
 */
export function FormModal({
  visible,
  title,
  onClose,
  scrollRef,
  footer,
  children,
}: {
  visible: boolean
  title: string
  onClose: () => void
  scrollRef: RefObject<ScrollView | null>
  footer?: ReactNode
  children: ReactNode
}) {
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardSafe style={ui.fill} scrollRef={scrollRef}>
        <View style={ui.overlay}>
          <View style={ui.sheet}>
            <View style={ui.header}>
              <Text style={ui.title} numberOfLines={1}>
                {title}
              </Text>
              <Pressable
                onPress={onClose}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="סגור"
                style={ui.closeBtn}
              >
                <Text style={ui.closeText}>×</Text>
              </Pressable>
            </View>
            <ScrollView
              ref={scrollRef}
              style={ui.scroll}
              contentContainerStyle={ui.scrollContent}
              keyboardShouldPersistTaps="handled"
            >
              {children}
            </ScrollView>
            {footer ? <View style={ui.footer}>{footer}</View> : null}
          </View>
        </View>
      </KeyboardSafe>
    </Modal>
  )
}

const ui = StyleSheet.create({
  fill: { flex: 1 },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    borderWidth: 1,
    borderColor: colors.border,
    maxHeight: '92%',
  },
  header: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 4,
    gap: 8,
  },
  title: { flex: 1, color: colors.text, fontSize: 17, fontWeight: '700', textAlign: 'right', writingDirection: 'rtl' },
  closeBtn: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  closeText: { color: colors.textMuted, fontSize: 28, lineHeight: 32 },
  scroll: { flexGrow: 0 },
  scrollContent: { paddingHorizontal: 16, paddingBottom: 16, gap: 12 },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: 8,
  },
  field: { gap: 6 },
  fieldLabelRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 6 },
  aiBadge: {
    color: colors.accent,
    backgroundColor: colors.accent + '22',
    fontSize: 10,
    fontWeight: '700',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
})
