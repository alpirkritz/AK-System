import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native'
import { useBringFocusedFieldIntoView } from '../KeyboardSafe'
import { EmptyState } from '../EmptyState'
import { KpiCard } from '../KpiCard'
import { SectionHeader } from '../SectionHeader'
import { Text, TextInput } from '../Text'
import { fetchAccountsSnapshot } from '../../lib/data'
import {
  fetchBankConnections,
  submitBankOtp,
  syncBankConnection,
  type BankConnection,
} from '../../lib/data-finance'
import { asNum, BANK_STATUS_META, fmtMoney, fmtShortDateTime, maskAccount } from '../../lib/finance-format'
import { colors, radius } from '../../lib/theme'
import { fin, ResultBanner } from '../SheetForm'

type Snapshot = {
  totalBankBalance?: number
  totalCreditCardBalance?: number
  connectedCount?: number
  lastSyncAt?: string | null
}

const TONE_COLOR = { ok: colors.success, muted: colors.textFaint, bad: colors.coral, warn: colors.warning }

/** A sync in flight, or a bank waiting for a code / a security check: poll like the web does. */
const POLL_MS = 2500

/**
 * "חשבונות": balances plus the bank / card connections, each with its own sync and — when the
 * bank asks for it — the SMS code. Read and act only: connections are added on the web.
 */
export function AccountsSection({ token }: { token: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [connections, setConnections] = useState<BankConnection[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [syncingId, setSyncingId] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [otp, setOtp] = useState<Record<string, string>>({})
  const [otpBusyId, setOtpBusyId] = useState<string | null>(null)
  const scrollRef = useRef<ScrollView>(null)
  useBringFocusedFieldIntoView(scrollRef)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const load = useCallback(
    async (mode: 'initial' | 'refresh' | 'silent' = 'initial') => {
      if (mode === 'refresh') setRefreshing(true)
      if (mode === 'initial') setLoading(true)
      if (mode !== 'silent') setError(null)
      try {
        const [snap, conns] = await Promise.all([fetchAccountsSnapshot(token), fetchBankConnections(token)])
        if (!alive.current) return
        setSnapshot((snap ?? null) as Snapshot | null)
        setConnections(conns)
      } catch (err) {
        if (alive.current && mode !== 'silent') setError(err instanceof Error ? err.message : 'טעינה נכשלה')
      } finally {
        if (alive.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [token],
  )

  useEffect(() => {
    void load()
  }, [load])

  const waiting = connections.some((c) => c.status === 'awaiting_otp' || c.status === 'awaiting_captcha')
  const shouldPoll = syncingId !== null || waiting
  useEffect(() => {
    if (!shouldPoll) return
    const timer = setInterval(() => void load('silent'), POLL_MS)
    return () => clearInterval(timer)
  }, [shouldPoll, load])

  const onSync = async (id: string) => {
    if (syncingId) return
    setSyncingId(id)
    setMessage(null)
    try {
      const res = await syncBankConnection(token, id)
      if (!alive.current) return
      setMessage(
        res.success
          ? `סונכרנו ${res.accountsSynced ?? 0} חשבונות — ${res.transactionsInserted ?? 0} תנועות חדשות`
          : `שגיאה: ${res.error ?? 'סנכרון נכשל'}`,
      )
    } catch (err) {
      if (alive.current) setMessage(`שגיאה: ${err instanceof Error ? err.message : 'סנכרון נכשל'}`)
    } finally {
      if (alive.current) {
        setSyncingId(null)
        void load('silent')
      }
    }
  }

  const onSubmitOtp = async (id: string) => {
    const code = (otp[id] ?? '').trim()
    if (code.length < 4 || code.length > 12) {
      setMessage('שגיאה: הזן קוד אימות בן 4 ספרות לפחות')
      return
    }
    setOtpBusyId(id)
    try {
      await submitBankOtp(token, id, code)
      if (!alive.current) return
      setOtp((prev) => ({ ...prev, [id]: '' }))
      setMessage('הקוד נשלח — ממשיכים בסנכרון…')
      void load('silent')
    } catch (err) {
      if (alive.current) setMessage(`שגיאה: ${err instanceof Error ? err.message : 'שליחת הקוד נכשלה'}`)
    } finally {
      if (alive.current) setOtpBusyId(null)
    }
  }

  if (loading) {
    return (
      <View style={fin.center}>
        <ActivityIndicator color={colors.accent} size="large" />
      </View>
    )
  }

  return (
    <ScrollView
      ref={scrollRef}
      contentContainerStyle={fin.scrollPad}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => void load('refresh')} tintColor={colors.accent} />
      }
    >
      {error ? (
        <Text style={fin.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}

      <View style={fin.kpiRow}>
        <KpiCard value={fmtMoney(snapshot?.totalBankBalance ?? 0)} label="יתרה בבנקים" color={colors.success} />
        <KpiCard value={fmtMoney(snapshot?.totalCreditCardBalance ?? 0)} label="חיובי אשראי" color={colors.coral} />
      </View>
      <View style={fin.kpiRow}>
        <KpiCard
          value={snapshot?.connectedCount ?? 0}
          label="חשבונות מחוברים"
          sublabel={`${connections.length} חיבורים מוגדרים`}
          color={colors.text}
        />
        <KpiCard value={fmtShortDateTime(snapshot?.lastSyncAt)} label="סנכרון אחרון" color={colors.text} />
      </View>

      <SectionHeader title={`חיבורים (${connections.length})`} style={fin.sectionInline} />
      <ResultBanner text={message} />

      {connections.length === 0 ? (
        <EmptyState icon="🏦" text="אין חשבונות מחוברים עדיין" hint="חיבור בנק או כרטיס אשראי נעשה מהאתר" compact />
      ) : (
        connections.map((c) => {
          const meta = BANK_STATUS_META[c.status] ?? { label: c.status, tone: 'muted' as const }
          const tone = TONE_COLOR[meta.tone]
          const syncing = syncingId === c.id
          return (
            <View key={c.id} style={styles.connection}>
              <View style={fin.rowBetween}>
                <Text style={[fin.bodyStrong, styles.flexText]} numberOfLines={1}>
                  {c.displayName}
                </Text>
                <View style={[fin.pill, { backgroundColor: tone + '22' }]}>
                  <Text style={[fin.pillText, { color: tone }]}>{meta.label}</Text>
                </View>
              </View>
              <Text style={fin.muted}>
                {c.provider} · סנכרון אחרון: {fmtShortDateTime(c.lastSyncAt)}
              </Text>
              {c.status === 'error' && c.lastError ? <Text style={fin.error}>{c.lastError}</Text> : null}

              {c.accounts.map((a) => (
                <View key={a.id} style={styles.account}>
                  <Text style={[fin.body, styles.flexText]}>
                    {a.accountType === 'credit_card' ? '💳' : '🏦'} {maskAccount(a.accountNumber)}
                  </Text>
                  <Text style={[fin.amount, { color: colors.text }]}>
                    {a.balance != null ? fmtMoney(asNum(a.balance), a.balanceCurrency) : 'אין יתרה'}
                  </Text>
                </View>
              ))}

              {c.status === 'awaiting_otp' ? (
                <View style={styles.otpBox}>
                  <Text style={[fin.bodyStrong, { color: colors.warning }]}>נדרש קוד אימות</Text>
                  <Text style={fin.muted}>
                    הזן את הקוד שקיבלת מהבנק (SMS). אחרי אימות מוצלח המכשיר יישמר לסנכרונים הבאים.
                  </Text>
                  <View style={styles.otpRow}>
                    <TextInput
                      style={[fin.input, styles.otpInput]}
                      value={otp[c.id] ?? ''}
                      onChangeText={(value) => setOtp((prev) => ({ ...prev, [c.id]: value.replace(/\s+/g, '') }))}
                      placeholder="קוד"
                      placeholderTextColor={colors.textFaint}
                      keyboardType="number-pad"
                      autoComplete="sms-otp"
                      textContentType="oneTimeCode"
                      maxLength={12}
                      textAlign="center"
                      accessibilityLabel={`קוד אימות עבור ${c.displayName}`}
                    />
                    <Pressable
                      style={[fin.primaryBtn, otpBusyId === c.id && fin.disabled]}
                      disabled={otpBusyId === c.id}
                      onPress={() => void onSubmitOtp(c.id)}
                      accessibilityRole="button"
                    >
                      <Text style={fin.primaryBtnText}>{otpBusyId === c.id ? 'שולח...' : 'שלח קוד'}</Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}

              {c.status === 'awaiting_captcha' ? (
                <Text style={fin.warn}>הבנק מציג אימות אבטחה — אפשר להשלים אותו מהאתר (חשבונות ▸ מסך הבנק).</Text>
              ) : null}

              <Pressable
                style={[fin.secondaryBtn, (syncing || syncingId !== null) && fin.disabled]}
                disabled={syncingId !== null}
                onPress={() => void onSync(c.id)}
                accessibilityRole="button"
                accessibilityLabel={`סנכרן את ${c.displayName}`}
              >
                <Text style={fin.secondaryBtnText}>{syncing ? '⏳ מסנכרן...' : '🔄 סנכרן עכשיו'}</Text>
              </Pressable>
            </View>
          )
        })
      )}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  flexText: { flex: 1 },
  connection: {
    backgroundColor: colors.surfaceCard,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: 8,
  },
  account: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  otpBox: {
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: colors.warning + '55',
    backgroundColor: colors.warning + '14',
    padding: 12,
    gap: 8,
  },
  otpRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  otpInput: { flex: 1 },
})
