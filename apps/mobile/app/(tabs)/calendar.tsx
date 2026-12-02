import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native'
import { Text } from '../../components/Text'
import { BottomSheetScaffold } from '../../components/BottomSheetScaffold'
import { Card } from '../../components/Card'
import { EmptyState } from '../../components/EmptyState'
import { SegmentControl } from '../../components/SegmentControl'
import { useAuth } from '../../lib/auth'
import {
  fetchCalendarConflicts,
  fetchGoogleCalendarAccounts,
  startGoogleCalendarOAuth,
  type GoogleAccountStatus,
} from '../../lib/data'
import {
  fetchCalendarEventsWithErrors,
  fetchCalendarMeetingLinks,
  type GoogleCalendarFetchError,
  type MobileCalEventDetail,
} from '../../lib/data-meetings'
import {
  calendarRange,
  descriptionToText,
  isJoinLink,
  locationUrl,
  meetingLinkLabel,
  shiftAnchor,
  type CalendarRangeKey,
} from '../../lib/calendar-range'
import { dayKey } from '../../lib/meeting-time'
import { colors, radius } from '../../lib/theme'

const OAUTH_REDIRECT = 'helm://calendar'

type RangeKey = CalendarRangeKey
type MobileCalEvent = MobileCalEventDetail

const RSVP_LABEL: Record<string, string> = {
  accepted: 'אישרתי',
  declined: 'דחיתי',
  tentative: 'אולי',
  needsAction: 'ממתין לתגובה',
}

function startOfToday(): Date {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}

function formatFullDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}

function formatRangeLabel(start: Date, end: Date): string {
  const short = (d: Date) => d.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' })
  if (dayKey(start) === dayKey(end)) {
    return start.toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long' })
  }
  return `${short(start)} – ${short(end)}`
}

function formatEventTime(ev: MobileCalEvent): string {
  if (ev.isAllDay) return 'כל היום'
  const start = new Date(ev.start)
  const end = new Date(ev.end)
  const fmt = (d: Date) =>
    d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', hour12: false })
  return `${fmt(start)} – ${fmt(end)}`
}

function formatDayHeader(iso: string): string {
  const d = new Date(iso + 'T00:00:00')
  return d.toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long' })
}

function oauthMessageFromParams(params: {
  google_connected?: string
  google_error?: string
  email?: string
}): string | null {
  if (params.google_connected === '1') {
    return params.email ? `חשבון ${params.email} חובר` : 'היומן חובר'
  }
  if (params.google_error) {
    const messages: Record<string, string> = {
      no_refresh_token: 'Google לא החזיר הרשאה קבועה — נסה שוב',
      oauth_failed: 'שגיאת חיבור ליומן — נסה שוב',
      no_code: 'החיבור בוטל',
    }
    return messages[params.google_error] || 'שגיאת חיבור ליומן'
  }
  return null
}

type AgendaItem = { kind: 'header'; key: string; label: string } | { kind: 'event'; key: string; event: MobileCalEvent }

export default function CalendarScreen() {
  const { token } = useAuth()
  const router = useRouter()
  const oauthParams = useLocalSearchParams<{
    google_connected?: string
    google_error?: string
    email?: string
  }>()
  const [range, setRange] = useState<RangeKey>('day')
  const [events, setEvents] = useState<MobileCalEvent[]>([])
  const [accounts, setAccounts] = useState<GoogleAccountStatus[]>([])
  const [conflictIds, setConflictIds] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [oauthMsg, setOauthMsg] = useState<string | null>(null)
  const hasLoadedOnce = useRef(false)
  /** First day shown; the week range snaps it back to Sunday. */
  const [anchor, setAnchor] = useState<Date>(startOfToday)
  const [googleErrors, setGoogleErrors] = useState<GoogleCalendarFetchError[]>([])
  /** Calendar event id → CRM meeting id. */
  const [meetingLinks, setMeetingLinks] = useState<Record<string, string>>({})
  const [selected, setSelected] = useState<MobileCalEvent | null>(null)

  const { start: rangeStart, end: rangeEnd } = useMemo(() => calendarRange(anchor, range), [anchor, range])
  const startDate = dayKey(rangeStart)
  const endDate = dayKey(rangeEnd)
  const showingToday = (() => {
    const today = dayKey(new Date())
    return startDate <= today && today <= endDate
  })()

  const requestSeq = useRef(0)
  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (!token) return
      mode === 'refresh' ? setRefreshing(true) : setLoading(true)
      setError(null)
      // Quick prev/next taps overlap: only the latest request may fill the screen.
      const seq = ++requestSeq.current
      try {
        const [calendar, conflicts, googleAccounts, links] = await Promise.all([
          fetchCalendarEventsWithErrors(token, startDate, endDate),
          fetchCalendarConflicts(token, startDate, endDate).catch(() => []),
          fetchGoogleCalendarAccounts(token).catch(() => [] as GoogleAccountStatus[]),
          fetchCalendarMeetingLinks(token).catch(() => null),
        ])
        if (seq !== requestSeq.current) return
        setGoogleErrors(calendar.googleErrors)
        if (links) setMeetingLinks(links)
        setEvents(
          calendar.events
            .filter((e) => e.status !== 'cancelled')
            .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime()),
        )
        const ids = new Set<string>()
        for (const c of conflicts) {
          const pair = c as { eventA?: { id: string }; eventB?: { id: string } }
          if (pair.eventA?.id) ids.add(pair.eventA.id)
          if (pair.eventB?.id) ids.add(pair.eventB.id)
        }
        setConflictIds(ids)
        setAccounts(googleAccounts)
        hasLoadedOnce.current = true
      } catch (err) {
        if (seq === requestSeq.current) {
          setError(err instanceof Error ? err.message : 'טעינת היומן נכשלה')
        }
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [token, startDate, endDate],
  )

  // Initial load, and reload whenever the range or the dates change. After the first load
  // the list stays on screen (pull-to-refresh spinner) so the navigation row never blinks.
  useEffect(() => {
    void load(hasLoadedOnce.current ? 'refresh' : 'initial')
  }, [load])

  // Refetch on every focus too (e.g. an event edited/created elsewhere).
  useFocusEffect(
    useCallback(() => {
      if (!token || !hasLoadedOnce.current) return
      void load('refresh')
    }, [token, load]),
  )

  useEffect(() => {
    void WebBrowser.warmUpAsync()
    return () => {
      void WebBrowser.coolDownAsync()
    }
  }, [])

  useEffect(() => {
    const msg = oauthMessageFromParams(oauthParams)
    if (msg) setOauthMsg(msg)
  }, [oauthParams])

  const onConnect = async () => {
    if (!token || connecting) return
    setConnecting(true)
    setError(null)
    try {
      const { authUrl } = await startGoogleCalendarOAuth(token)
      const result = await WebBrowser.openAuthSessionAsync(authUrl, OAUTH_REDIRECT)
      if (result.type === 'success' && result.url) {
        const parsed = new URL(result.url)
        const msg = oauthMessageFromParams({
          google_connected: parsed.searchParams.get('google_connected') ?? undefined,
          google_error: parsed.searchParams.get('google_error') ?? undefined,
          email: parsed.searchParams.get('email') ?? undefined,
        })
        if (msg) setOauthMsg(msg)
      }
      await load('refresh')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאת חיבור ליומן')
    } finally {
      setConnecting(false)
    }
  }

  const agenda = useMemo((): AgendaItem[] => {
    const items: AgendaItem[] = []
    let lastDay = ''
    for (const ev of events) {
      const day = ev.start.slice(0, 10)
      if (day !== lastDay) {
        lastDay = day
        items.push({ kind: 'header', key: `h-${day}`, label: formatDayHeader(day) })
      }
      items.push({ kind: 'event', key: ev.id, event: ev })
    }
    return items
  }, [events])

  const openUrl = (url: string) => {
    // Links come from calendar data: only ever hand web URLs to the OS.
    if (!/^https?:\/\//i.test(url)) return
    void Linking.openURL(url).catch(() => setError('לא ניתן לפתוח את הקישור'))
  }

  const openMeeting = (meetingId: string) => {
    setSelected(null)
    router.push(`/meeting/${meetingId}` as Href)
  }

  const disconnected = accounts.length === 0
  const connectLabel = disconnected ? 'חבר יומן Google' : 'חבר חשבון נוסף'

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    )
  }

  return (
    <View style={styles.flex}>
      <View style={styles.connectCard}>
        {accounts.length > 0 ? (
          accounts.map((account) => (
            <View key={account.email} style={styles.accountRow}>
              <Text style={styles.accountEmail}>{account.email}</Text>
              <Text
                style={[
                  styles.accountStatus,
                  account.status === 'error' ? styles.accountError : styles.accountOk,
                ]}
              >
                {account.status === 'error' ? 'שגיאת חיבור' : 'פעיל'}
              </Text>
            </View>
          ))
        ) : (
          <Text style={styles.disconnectedHint}>אין יומן מחובר</Text>
        )}
        <Pressable
          style={[styles.connectBtn, connecting && styles.connectBtnDisabled]}
          onPress={() => void onConnect()}
          disabled={connecting}
          accessibilityRole="button"
          accessibilityLabel={connectLabel}
        >
          {connecting ? (
            <ActivityIndicator color={colors.bg} />
          ) : (
            <Text style={styles.connectBtnText}>{connectLabel}</Text>
          )}
        </Pressable>
      </View>

      {oauthMsg ? <Text style={styles.oauthMsg}>{oauthMsg}</Text> : null}

      <View style={styles.segmentWrap}>
        <SegmentControl
          segments={[
            { key: 'day', label: 'יום' },
            { key: '3days', label: '3 ימים' },
            { key: 'week', label: 'שבוע' },
          ]}
          selected={range}
          onSelect={(k) => setRange(k as RangeKey)}
        />
      </View>

      {/* Date navigation. RTL: the earlier range is to the right. */}
      <View style={styles.navRow}>
        <Pressable
          onPress={() => setAnchor((a) => shiftAnchor(a, range, -1))}
          style={styles.navBtn}
          accessibilityRole="button"
          accessibilityLabel="הקודם"
        >
          <Text style={styles.navArrow}>›</Text>
        </Pressable>
        <Text style={styles.navLabel} numberOfLines={1}>
          {formatRangeLabel(rangeStart, rangeEnd)}
        </Text>
        <Pressable
          onPress={() => setAnchor((a) => shiftAnchor(a, range, 1))}
          style={styles.navBtn}
          accessibilityRole="button"
          accessibilityLabel="הבא"
        >
          <Text style={styles.navArrow}>‹</Text>
        </Pressable>
        <Pressable
          onPress={() => setAnchor(startOfToday())}
          disabled={showingToday}
          style={[styles.todayBtn, showingToday && styles.todayBtnDisabled]}
          accessibilityRole="button"
          accessibilityLabel="חזור להיום"
        >
          <Text style={styles.todayBtnText}>היום</Text>
        </Pressable>
      </View>

      {googleErrors.length > 0 ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorBannerTitle}>לא ניתן לטעון אירועים מ-Google Calendar</Text>
          {googleErrors.map((e) => (
            <Text key={e.email} style={styles.errorBannerLine}>
              {e.email}: {e.message}
            </Text>
          ))}
          <Pressable
            onPress={() => void onConnect()}
            disabled={connecting}
            style={styles.errorBannerBtn}
            accessibilityRole="button"
            accessibilityLabel="לחיבור מחדש"
          >
            <Text style={styles.errorBannerBtnText}>לחיבור מחדש ←</Text>
          </Pressable>
        </View>
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <FlatList
        data={agenda}
        keyExtractor={(item) => item.key}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => load('refresh')} tintColor={colors.accent} />
        }
        ListEmptyComponent={
          <EmptyState
            icon="📅"
            text={disconnected ? 'אין יומן מחובר' : 'אין אירועים בטווח שנבחר'}
            hint={disconnected ? 'חבר חשבון Google כדי לראות אירועים' : undefined}
          />
        }
        renderItem={({ item }) => {
          if (item.kind === 'header') {
            return <Text style={styles.dayHeader}>{item.label}</Text>
          }
          const ev = item.event
          const isConflict = conflictIds.has(ev.id)
          return (
            <Card
              style={[styles.eventCard, isConflict && styles.conflictCard]}
              onPress={() => setSelected(ev)}
              accessibilityLabel={`${ev.title}, ${formatEventTime(ev)}${isConflict ? ', התנגשות' : ''}`}
            >
              <Text style={styles.eventTitle}>{ev.title}</Text>
              <Text style={styles.eventTime}>{formatEventTime(ev)}</Text>
              {ev.location && !isJoinLink(ev.location) ? (
                <Text style={styles.eventLocation} numberOfLines={1}>
                  📍 {ev.location}
                </Text>
              ) : null}
              {isConflict ? <Text style={styles.conflictBadge}>⚠ התנגשות</Text> : null}
            </Card>
          )
        }}
      />

      <EventSheet
        event={selected}
        meetingId={selected ? meetingLinks[selected.id] ?? null : null}
        onClose={() => setSelected(null)}
        onOpenUrl={openUrl}
        onOpenMeeting={openMeeting}
      />
    </View>
  )
}

/** Event details (web `EventDetailPanel`): time, calendar, location, description, links. */
function EventSheet({
  event,
  meetingId,
  onClose,
  onOpenUrl,
  onOpenMeeting,
}: {
  event: MobileCalEvent | null
  meetingId: string | null
  onClose: () => void
  onOpenUrl: (url: string) => void
  onOpenMeeting: (meetingId: string) => void
}) {
  const location = event?.location?.trim() ?? ''
  const description = event ? descriptionToText(event.description) : ''
  const cancelled = event?.status === 'cancelled'
  const struck = cancelled || event?.rsvp === 'declined'
  return (
    <BottomSheetScaffold title={event?.title ?? ''} visible={event !== null} onClose={onClose}>
      {event ? (
        <ScrollView style={styles.sheetScroll} contentContainerStyle={styles.sheetBody}>
          {cancelled || event.status === 'tentative' || (event.rsvp && event.rsvp !== 'accepted') ? (
            <View style={styles.sheetBadges}>
              {cancelled ? (
                <View style={[styles.sheetBadge, styles.sheetBadgeDanger]}>
                  <Text style={[styles.sheetBadgeText, { color: colors.coral }]}>בוטל</Text>
                </View>
              ) : null}
              {event.status === 'tentative' ? (
                <View style={[styles.sheetBadge, styles.sheetBadgeWarn]}>
                  <Text style={[styles.sheetBadgeText, { color: colors.warning }]}>ממתין לאישור</Text>
                </View>
              ) : null}
              {event.rsvp && event.rsvp !== 'accepted' && RSVP_LABEL[event.rsvp] ? (
                <View style={styles.sheetBadge}>
                  <Text style={styles.sheetBadgeText}>{RSVP_LABEL[event.rsvp]}</Text>
                </View>
              ) : null}
            </View>
          ) : null}

          <View style={styles.sheetRow}>
            <Text style={styles.sheetIcon}>📅</Text>
            <View style={styles.sheetRowBody}>
              <Text style={[styles.sheetPrimary, struck && styles.sheetStruck]}>{formatFullDate(event.start)}</Text>
              <Text style={styles.sheetSecondary}>{formatEventTime(event)}</Text>
            </View>
          </View>

          {event.calendarName ? (
            <View style={styles.sheetRow}>
              <View style={styles.sheetIconSlot}>
                <View style={[styles.calendarDot, { backgroundColor: event.calendarColor ?? colors.textNav }]} />
              </View>
              <View style={styles.sheetRowBody}>
                <Text style={styles.sheetPrimary}>{event.calendarName}</Text>
                <Text style={styles.sheetSecondary}>
                  {(event.calendarId ?? '').startsWith('apple:') ? 'Exchange/Mac' : 'Google'}
                </Text>
              </View>
            </View>
          ) : null}

          {location ? (
            <Pressable
              onPress={() => onOpenUrl(locationUrl(location))}
              style={styles.sheetRow}
              accessibilityRole="link"
              accessibilityLabel={isJoinLink(location) ? meetingLinkLabel(location) : `מיקום ${location}`}
            >
              <Text style={styles.sheetIcon}>📍</Text>
              <View style={styles.sheetRowBody}>
                <Text style={styles.sheetLink}>
                  {isJoinLink(location) ? meetingLinkLabel(location) : `${location} ↗`}
                </Text>
              </View>
            </Pressable>
          ) : null}

          {description ? (
            <View style={styles.sheetRow}>
              <Text style={styles.sheetIcon}>📝</Text>
              <View style={styles.sheetRowBody}>
                <Text style={styles.sheetDescription} selectable>
                  {description}
                </Text>
              </View>
            </View>
          ) : null}

          <View style={styles.sheetFooter}>
            {meetingId ? (
              <Pressable
                onPress={() => onOpenMeeting(meetingId)}
                style={[styles.sheetBtn, styles.sheetBtnPrimary]}
                accessibilityRole="button"
              >
                <Text style={styles.sheetBtnPrimaryText}>פתח פגישה במערכת</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => onOpenUrl(event.htmlLink || 'https://calendar.google.com')}
              style={styles.sheetBtn}
              accessibilityRole="link"
            >
              <Text style={styles.sheetBtnText}>פתח בגוגל קלנדר ↗</Text>
            </Pressable>
          </View>
        </ScrollView>
      ) : null}
    </BottomSheetScaffold>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  connectCard: {
    marginHorizontal: 16,
    marginTop: 12,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    gap: 10,
  },
  accountRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  accountEmail: {
    color: colors.text,
    fontSize: 14,
    flex: 1,
    textAlign: 'right',
  },
  accountStatus: { fontSize: 12, fontWeight: '600' },
  accountOk: { color: colors.success },
  accountError: { color: colors.error },
  disconnectedHint: {
    color: colors.textMuted,
    fontSize: 14,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  connectBtn: {
    backgroundColor: colors.accent,
    borderRadius: 8,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
  },
  connectBtnDisabled: { opacity: 0.5 },
  connectBtnText: {
    color: colors.bg,
    fontSize: 15,
    fontWeight: '600',
    writingDirection: 'rtl',
  },
  oauthMsg: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'center',
    paddingHorizontal: 16,
    paddingTop: 8,
    writingDirection: 'rtl',
  },
  segmentWrap: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  list: { paddingHorizontal: 16, paddingBottom: 24, flexGrow: 1 },
  dayHeader: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 16,
    marginBottom: 8,
  },
  eventCard: { marginBottom: 8 },
  conflictCard: { borderColor: colors.coral, borderWidth: 2 },
  eventTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  eventTime: { color: colors.textMuted, fontSize: 13, textAlign: 'right', marginTop: 4 },
  eventLocation: {
    color: colors.textFaint,
    fontSize: 12,
    textAlign: 'right',
    writingDirection: 'rtl',
    marginTop: 4,
  },
  navRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingTop: 4,
  },
  navBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  navArrow: { color: colors.accent, fontSize: 26, lineHeight: 30 },
  navLabel: {
    flex: 1,
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
    textAlign: 'center',
    writingDirection: 'rtl',
  },
  todayBtn: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: radius.button,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  todayBtnDisabled: { opacity: 0.45 },
  todayBtnText: { color: colors.text, fontSize: 14, fontWeight: '600', writingDirection: 'rtl' },
  errorBanner: {
    marginHorizontal: 16,
    marginTop: 8,
    padding: 12,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.coral + '55',
    backgroundColor: colors.coral + '11',
    gap: 4,
  },
  errorBannerTitle: {
    color: colors.dangerText,
    fontSize: 14,
    fontWeight: '600',
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  errorBannerLine: { color: colors.textMuted, fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  errorBannerBtn: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-end' },
  errorBannerBtnText: { color: colors.accent, fontSize: 14, fontWeight: '600', writingDirection: 'rtl' },
  sheetScroll: { flexGrow: 0 },
  sheetBody: { paddingHorizontal: 16, paddingBottom: 8, gap: 14 },
  sheetBadges: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 6 },
  sheetBadge: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.pill,
  },
  sheetBadgeDanger: { backgroundColor: colors.coral + '22' },
  sheetBadgeWarn: { backgroundColor: colors.warning + '22' },
  sheetBadgeText: { color: colors.textMuted, fontSize: 11, fontWeight: '500', writingDirection: 'rtl' },
  sheetRow: { flexDirection: 'row-reverse', alignItems: 'flex-start', gap: 12, minHeight: 44 },
  sheetIcon: { width: 28, fontSize: 16, textAlign: 'center', marginTop: 2 },
  sheetIconSlot: { width: 28, height: 24, alignItems: 'center', justifyContent: 'center' },
  calendarDot: { width: 12, height: 12, borderRadius: 6 },
  sheetRowBody: { flex: 1, minWidth: 0 },
  sheetPrimary: { color: colors.text, fontSize: 15, textAlign: 'right', writingDirection: 'rtl' },
  sheetStruck: { color: colors.textFaint, textDecorationLine: 'line-through' },
  sheetSecondary: { color: colors.textFaint, fontSize: 13, textAlign: 'right', marginTop: 2 },
  sheetLink: { color: colors.info, fontSize: 15, textAlign: 'right', writingDirection: 'rtl' },
  sheetDescription: {
    color: colors.textMuted,
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  sheetFooter: { gap: 8, paddingTop: 4 },
  sheetBtn: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.button,
    backgroundColor: colors.surfaceRaised,
  },
  sheetBtnText: { color: colors.text, fontSize: 15, fontWeight: '600', writingDirection: 'rtl' },
  sheetBtnPrimary: { backgroundColor: colors.accent },
  sheetBtnPrimaryText: { color: colors.bg, fontSize: 15, fontWeight: '700', writingDirection: 'rtl' },
  conflictBadge: { color: colors.coral, fontSize: 12, textAlign: 'right', marginTop: 6, fontWeight: '600' },
  error: { color: colors.error, textAlign: 'center', padding: 8, writingDirection: 'rtl' },
})
