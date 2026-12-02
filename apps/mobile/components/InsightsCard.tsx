import { useCallback, useState } from 'react'
import { Alert, Pressable, StyleSheet, View } from 'react-native'
import { useFocusEffect, useRouter, type Href } from 'expo-router'
import { Text } from './Text'
import { createTrpcClient } from '../lib/trpc'
import { colors, radius } from '../lib/theme'

/**
 * Cross-domain insights ("תובנות חוצות-תחומים") — the phone version of the web
 * dashboard's HarnessWidget. Labels mirror HARNESS_CARD_LABELS in @ak-system/types
 * (duplicated, like the rest of lib/theme.ts, so Metro never resolves a workspace package).
 */
type Insight = {
  id: string
  title: string
  body: string
  severity: string
  personId: string | null
  tier?: 'insight' | 'maintenance'
  reopened?: boolean
  commitmentCount?: number
  muteLabel?: string | null
}

const SEVERITY_COLOR: Record<string, string> = {
  urgent: '#e8474a',
  attention: '#e8c547',
  info: '#4d9cf0',
}
const SEVERITY_LABEL: Record<string, string> = {
  urgent: 'דחוף',
  attention: 'לשים לב',
  info: 'לידיעה',
}

const COLLAPSED_COUNT = 3

export function InsightsCard({ token }: { token: string | null }) {
  const router = useRouter()
  const [insights, setInsights] = useState<Insight[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [showMaintenance, setShowMaintenance] = useState(false)

  const load = useCallback(async () => {
    if (!token) return
    try {
      const rows = (await createTrpcClient(token).harness.insights.query({ limit: 20 })) as Insight[]
      setInsights(Array.isArray(rows) ? rows : [])
    } catch {
      // Insights are an extra: the dashboard stays usable without them.
    }
  }, [token])

  useFocusEffect(
    useCallback(() => {
      void load()
    }, [load]),
  )

  const run = async (insight: Insight, action: () => Promise<unknown>) => {
    setBusyId(insight.id)
    try {
      await action()
      setInsights((prev) => prev.filter((i) => i.id !== insight.id))
    } catch (err) {
      Alert.alert('הפעולה נכשלה', err instanceof Error ? err.message : 'נסה שוב')
      void load()
    } finally {
      setBusyId(null)
    }
  }

  const onActed = (insight: Insight) => {
    if (!token) return
    const client = createTrpcClient(token)
    const act = (closeUnderlying: boolean) =>
      run(insight, () => client.harness.markActed.mutate({ id: insight.id, closeUnderlying }))
    const count = insight.commitmentCount ?? 0
    if (count === 0) {
      void act(true)
      return
    }
    Alert.alert('טיפלתי', undefined, [
      {
        text: count === 1 ? 'סגור גם את ההתחייבות' : 'סגור גם את ההתחייבויות',
        onPress: () => void act(true),
      },
      { text: 'רק סמן שטיפלתי', onPress: () => void act(false) },
      { text: 'ביטול', style: 'cancel' },
    ])
  }

  const onSnooze = (insight: Insight) => {
    if (!token) return
    const client = createTrpcClient(token)
    const snooze = (days: 1 | 3 | 7) =>
      run(insight, () => client.harness.snoozeInsight.mutate({ id: insight.id, days }))
    Alert.alert('לא עכשיו', 'מתי להציג שוב?', [
      { text: 'מחר', onPress: () => void snooze(1) },
      { text: '3 ימים', onPress: () => void snooze(3) },
      { text: 'שבוע', onPress: () => void snooze(7) },
    ])
  }

  const onDismiss = (insight: Insight, reason: 'not_relevant' | 'wrong') => {
    if (!token) return
    const client = createTrpcClient(token)
    const dismiss = (muteEntity: boolean) =>
      run(insight, () =>
        client.harness.dismissInsight.mutate({ id: insight.id, reason, muteEntity }),
      )
    if (reason === 'wrong' || !insight.muteLabel) {
      void dismiss(false)
      return
    }
    Alert.alert('לא רלוונטי', undefined, [
      { text: 'אישור', onPress: () => void dismiss(false) },
      { text: `אל תציג שוב על ${insight.muteLabel}`, onPress: () => void dismiss(true) },
      { text: 'ביטול', style: 'cancel' },
    ])
  }

  if (insights.length === 0) return null

  // Same split as the web: maintenance cards stay folded unless urgent.
  const main = insights.filter((i) => i.tier !== 'maintenance' || i.severity === 'urgent')
  const maintenance = insights.filter((i) => i.tier === 'maintenance' && i.severity !== 'urgent')
  const shown = expanded ? main : main.slice(0, COLLAPSED_COUNT)

  const renderCard = (insight: Insight) => {
    const severity = SEVERITY_COLOR[insight.severity] ? insight.severity : 'info'
    const color = SEVERITY_COLOR[severity]
    const busy = busyId === insight.id
    return (
      <View key={insight.id} style={[styles.card, { borderRightColor: color }, busy && styles.busy]}>
        <View style={styles.headRow}>
          <View style={[styles.pill, { borderColor: color + '55', backgroundColor: color + '22' }]}>
            <Text style={[styles.pillText, { color }]}>{SEVERITY_LABEL[severity]}</Text>
          </View>
          {insight.reopened ? <Text style={styles.reopened}>חזר</Text> : null}
        </View>
        <Text style={styles.title}>{insight.title}</Text>
        {insight.body ? <Text style={styles.body}>{insight.body}</Text> : null}
        <View style={styles.actions}>
          <Pressable
            onPress={() => onActed(insight)}
            disabled={busy}
            style={[styles.btn, styles.btnPrimary]}
            accessibilityRole="button"
          >
            <Text style={styles.btnPrimaryText}>טיפלתי</Text>
          </Pressable>
          <Pressable
            onPress={() => onSnooze(insight)}
            disabled={busy}
            style={styles.btn}
            accessibilityRole="button"
          >
            <Text style={styles.btnText}>לא עכשיו</Text>
          </Pressable>
          <Pressable
            onPress={() => onDismiss(insight, 'not_relevant')}
            disabled={busy}
            style={styles.btn}
            accessibilityRole="button"
          >
            <Text style={styles.btnText}>לא רלוונטי</Text>
          </Pressable>
          <Pressable
            onPress={() => onDismiss(insight, 'wrong')}
            disabled={busy}
            style={styles.btn}
            accessibilityRole="button"
          >
            <Text style={styles.btnText}>לא נכון</Text>
          </Pressable>
          {insight.personId ? (
            <Pressable
              onPress={() => router.push(`/person/${insight.personId}` as Href)}
              style={styles.btn}
              accessibilityRole="button"
            >
              <Text style={styles.btnText}>פתח כרטיס</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    )
  }

  return (
    <View style={styles.section}>
      <Text style={styles.heading}>תובנות חוצות-תחומים</Text>
      {shown.map(renderCard)}
      {main.length > COLLAPSED_COUNT ? (
        <Pressable
          onPress={() => setExpanded((v) => !v)}
          style={styles.more}
          accessibilityRole="button"
        >
          <Text style={styles.moreText}>
            {expanded ? 'צמצם' : `עוד ${main.length - COLLAPSED_COUNT}`}
          </Text>
        </Pressable>
      ) : null}
      {maintenance.length > 0 ? (
        <>
          <Pressable
            onPress={() => setShowMaintenance((v) => !v)}
            style={styles.maintenanceRow}
            accessibilityRole="button"
          >
            <Text style={styles.maintenanceLabel}>תחזוקה ({maintenance.length})</Text>
            <Text style={styles.maintenanceTitles} numberOfLines={1}>
              {maintenance.map((m) => m.title).join(' · ')}
            </Text>
            <Text style={styles.maintenanceLabel}>{showMaintenance ? '▴' : '▾'}</Text>
          </Pressable>
          {showMaintenance ? maintenance.map(renderCard) : null}
        </>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  section: { marginTop: 12 },
  heading: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'right',
    writingDirection: 'rtl',
    paddingTop: 12,
    paddingBottom: 10,
  },
  card: {
    backgroundColor: colors.surfaceCard,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRightWidth: 3,
    paddingVertical: 14,
    paddingHorizontal: 16,
    marginBottom: 8,
    gap: 6,
  },
  busy: { opacity: 0.5 },
  headRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  pill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill, borderWidth: 1 },
  pillText: { fontSize: 11, fontWeight: '500', writingDirection: 'rtl' },
  reopened: { color: colors.textFaint, fontSize: 11, writingDirection: 'rtl' },
  title: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  body: {
    color: colors.textMuted,
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  actions: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  btn: {
    minHeight: 40,
    paddingHorizontal: 14,
    justifyContent: 'center',
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.border,
  },
  btnText: { color: colors.textNav, fontSize: 13, fontWeight: '500', writingDirection: 'rtl' },
  btnPrimary: { backgroundColor: colors.accent, borderColor: colors.accent },
  btnPrimaryText: { color: colors.bg, fontSize: 13, fontWeight: '600', writingDirection: 'rtl' },
  more: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  moreText: { color: colors.accent, fontSize: 13, fontWeight: '500' },
  maintenanceRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 8,
  },
  maintenanceLabel: { color: colors.textMuted, fontSize: 12, fontWeight: '600' },
  maintenanceTitles: {
    flex: 1,
    color: colors.textFaint,
    fontSize: 12,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
})
