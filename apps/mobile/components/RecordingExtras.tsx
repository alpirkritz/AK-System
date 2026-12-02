/**
 * Result-phase extras for the recorder screen, mirroring apps/web/src/app/voice/page.tsx:
 * "מי מדבר?" speaker identification with sample playback, the full transcript, and the
 * "הקלטות אחרונות" list. Read-only towards the recorder itself — nothing here records or uploads.
 */
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Share, StyleSheet, View } from 'react-native'
import { OptionPickerSheet } from './OptionPickerSheet'
import { Text } from './Text'
import { fetchPeople } from '../lib/data'
import {
  fetchRecentRecordings,
  fetchVoiceSpeakers,
  fetchVoiceTranscript,
  identifyVoiceSpeakers,
  voiceAudioSource,
  type VoiceSpeaker,
  type VoiceTranscript,
} from '../lib/data-voice'
import { colors, radius } from '../lib/theme'
import {
  formatTimestamp,
  groupTranscript,
  orderSpeakerCandidates,
  promptSpeakers,
  speakerAnswers,
  transcriptToPlainText,
} from '../lib/transcript'
import type { MobileVoiceRecording } from '../lib/voice'
import { isVoicePending, voiceClock, VOICE_STATUS_LABELS } from '../lib/voice-format'

type Named = { id: string; name: string }

/** A sample that never starts (expired link, missing file) should not leave the button stuck on "עצור". */
const SAMPLE_LOAD_TIMEOUT_MS = 15_000
const TURNS_PAGE = 60

// ─── Speaker identification ─────────────────────────────────────────────────

export function RecordingSpeakers({
  token,
  recordingId,
  recordingPeople,
  onSaved,
}: {
  token: string
  recordingId: string
  /** People tagged on the recording — offered first for each unknown speaker. */
  recordingPeople: Named[]
  /** Called after the answers were saved, so the parent can reload the refreshed analysis. */
  onSaved: () => void
}) {
  const [speakers, setSpeakers] = useState<VoiceSpeaker[]>([])
  const [directory, setDirectory] = useState<Named[]>([])
  // Answers stay local until the one "שמור זיהוי" press: a picked person, or "לא מזהה".
  const [picks, setPicks] = useState<Record<string, string | undefined>>({})
  const [skips, setSkips] = useState<Set<string>>(new Set())
  const [correcting, setCorrecting] = useState<Set<string>>(new Set())
  const [pickerFor, setPickerFor] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [analysisFailed, setAnalysisFailed] = useState(false)
  const [playing, setPlaying] = useState<string | null>(null)
  const [playError, setPlayError] = useState<string | null>(null)

  const playerRef = useRef<AudioPlayer | null>(null)
  const stopAtRef = useRef<number | null>(null)
  const pendingStartRef = useRef<number | null>(null)
  const seekingRef = useRef(false)
  const loadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const alive = useRef(true)

  const loadSpeakers = useCallback(async () => {
    try {
      const next = await fetchVoiceSpeakers(token, recordingId)
      if (alive.current) setSpeakers(next)
    } catch {
      // The prompt is optional: without the speaker list the rest of the result still stands.
    }
  }, [token, recordingId])

  useEffect(() => {
    alive.current = true
    void loadSpeakers()
    return () => {
      alive.current = false
    }
  }, [loadSpeakers])

  const clearLoadTimer = () => {
    if (loadTimerRef.current) clearTimeout(loadTimerRef.current)
    loadTimerRef.current = null
  }

  const stopSample = useCallback(() => {
    clearLoadTimer()
    pendingStartRef.current = null
    stopAtRef.current = null
    seekingRef.current = false
    try {
      playerRef.current?.pause()
    } catch {
      // player already released
    }
    if (alive.current) setPlaying(null)
  }, [])

  // Release the native player with the component.
  useEffect(
    () => () => {
      clearLoadTimer()
      try {
        playerRef.current?.remove()
      } catch {
        // already released
      }
      playerRef.current = null
    },
    [],
  )

  const visible = useMemo(() => promptSpeakers(speakers), [speakers])
  const needDirectory = visible.length > 0
  useEffect(() => {
    if (!needDirectory) return
    let active = true
    fetchPeople(token)
      .then((list) => {
        if (active) setDirectory(list.map((p) => ({ id: p.id, name: p.name })))
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [needDirectory, token])

  const startAt = (player: AudioPlayer, startSeconds: number) => {
    seekingRef.current = true
    player
      .seekTo(startSeconds)
      .then(() => {
        // "עצור" (or the timeout) may have landed while the seek was pending.
        if (!seekingRef.current) return
        seekingRef.current = false
        clearLoadTimer()
        player.play()
      })
      .catch(() => {
        setPlayError('לא ניתן להשמיע את הדגימה')
        stopSample()
      })
  }

  const ensurePlayer = (): AudioPlayer => {
    if (playerRef.current) return playerRef.current
    const player = createAudioPlayer(voiceAudioSource(token, recordingId), { updateInterval: 200 })
    player.addListener('playbackStatusUpdate', (status) => {
      // Seeking before the file is loaded is ignored, so the first sample waits for it.
      if (pendingStartRef.current !== null && status.isLoaded) {
        const start = pendingStartRef.current
        pendingStartRef.current = null
        startAt(player, start)
        return
      }
      if (seekingRef.current) return
      // Plays only the quoted segment: stop at its end.
      if (status.playing && stopAtRef.current !== null && status.currentTime >= stopAtRef.current) {
        stopSample()
        return
      }
      if (status.didJustFinish) stopSample()
    })
    playerRef.current = player
    return player
  }

  const playSample = (speaker: VoiceSpeaker) => {
    if (playing === speaker.speakerLabel) {
      stopSample()
      return
    }
    setPlayError(null)
    try {
      // The recorder leaves the session in a recording-capable mode; make sure the sample is audible.
      void setAudioModeAsync({ playsInSilentMode: true }).catch(() => undefined)
      const player = ensurePlayer()
      player.pause()
      clearLoadTimer()
      stopAtRef.current = speaker.sampleEndMs / 1000
      setPlaying(speaker.speakerLabel)
      loadTimerRef.current = setTimeout(() => {
        setPlayError('לא ניתן להשמיע את הדגימה')
        stopSample()
      }, SAMPLE_LOAD_TIMEOUT_MS)
      if (player.isLoaded) startAt(player, speaker.sampleStartMs / 1000)
      else pendingStartRef.current = speaker.sampleStartMs / 1000
    } catch {
      setPlayError('לא ניתן להשמיע את הדגימה')
      stopSample()
    }
  }

  const toggle = (set: Set<string>, label: string, on: boolean) => {
    const next = new Set(set)
    if (on) next.add(label)
    else next.delete(label)
    return next
  }

  const pickPerson = (label: string, personId: string | undefined) => {
    setPicks((prev) => ({ ...prev, [label]: personId }))
    if (personId) setSkips((prev) => toggle(prev, label, false))
  }

  const markSkip = (label: string, on: boolean) => {
    setSkips((prev) => toggle(prev, label, on))
    if (on) setPicks((prev) => ({ ...prev, [label]: undefined }))
  }

  const answers = speakerAnswers(speakers, picks, skips)

  const save = async () => {
    if (answers.length === 0 || saving) return
    stopSample()
    setSaving(true)
    setError(null)
    setAnalysisFailed(false)
    try {
      const res = await identifyVoiceSpeakers(token, recordingId, answers)
      if (!alive.current) return
      setAnalysisFailed(!!res.analysisError)
      setCorrecting(new Set())
      setPicks({})
      setSkips(new Set())
      await loadSpeakers()
      onSaved()
    } catch (err) {
      if (alive.current) setError(err instanceof Error ? err.message : 'שמירת הזיהוי נכשלה')
    } finally {
      if (alive.current) setSaving(false)
    }
  }

  if (visible.length === 0) {
    // Every speaker is answered; only a failed summary refresh is still worth saying.
    return analysisFailed ? (
      <Text style={styles.warn} accessibilityRole="alert">
        הזיהוי נשמר, אבל עדכון הסיכום נכשל
      </Text>
    ) : null
  }

  const hasUnknown = visible.some((s) => s.state === 'unknown')
  const nameById = new Map<string, string>([...directory, ...recordingPeople].map((p) => [p.id, p.name]))
  const { suggested, rest } = orderSpeakerCandidates(directory, recordingPeople, speakers)
  const pickerOptions = [
    ...suggested.map((p) => ({ id: p.id, label: p.name, meta: 'משתתף בהקלטה' })),
    ...rest.map((p) => ({ id: p.id, label: p.name })),
  ]

  return (
    <View style={styles.section}>
      <Text style={styles.sectionLabel}>מי מדבר?</Text>
      <Text style={styles.muted}>
        {hasUnknown
          ? 'שמע דגימה וסמן את האדם. מה שלא מזוהה אפשר לדלג עליו.'
          : 'הדוברים זוהו אוטומטית לפי הקול שלך והמשתתפים שאישרת.'}
      </Text>
      {playError ? <Text style={styles.error}>{playError}</Text> : null}

      {visible.map((speaker) => {
        const label = speaker.speakerLabel
        const isAuto = speaker.state === 'auto'
        const isEditing = !isAuto || correcting.has(label)
        const skipped = skips.has(label)
        const pickedId = picks[label]
        const isPlaying = playing === label
        return (
          <View key={label} style={styles.speakerCard}>
            <View style={styles.rowWrap}>
              <Text style={styles.pill}>{label}</Text>
              <Text style={styles.faint}>{speaker.segmentCount} קטעי דיבור</Text>
              {isAuto ? (
                <Text style={[styles.pill, styles.pillAccent]}>
                  זוהה אוטומטית{speaker.personName ? `: ${speaker.personName}` : ''}
                </Text>
              ) : null}
            </View>
            {speaker.sampleText ? <Text style={styles.quote}>“{speaker.sampleText}”</Text> : null}
            <Pressable
              style={styles.ghostBtn}
              onPress={() => playSample(speaker)}
              accessibilityRole="button"
              accessibilityLabel={`${isPlaying ? 'עצור דגימה' : 'השמע דגימה'} של ${label}`}
            >
              <Text style={styles.ghostBtnText}>{isPlaying ? '■ עצור' : '▶ השמע דגימה'}</Text>
            </Pressable>

            {isAuto && !isEditing ? (
              <Pressable
                style={styles.linkBtn}
                onPress={() => setCorrecting((prev) => toggle(prev, label, true))}
                accessibilityRole="button"
              >
                <Text style={styles.link}>לא נכון? תקן</Text>
              </Pressable>
            ) : null}

            {isEditing ? (
              <>
                {skipped ? (
                  <Text style={styles.muted}>יסומן כ"לא מזהה"</Text>
                ) : (
                  <Pressable
                    style={styles.select}
                    onPress={() => setPickerFor(label)}
                    disabled={saving}
                    accessibilityRole="button"
                    accessibilityLabel={`בחר אדם עבור ${label}`}
                  >
                    <Text style={[styles.selectText, !pickedId && styles.selectPlaceholder]} numberOfLines={1}>
                      {pickedId ? (nameById.get(pickedId) ?? 'נבחר') : 'בחר אדם'}
                    </Text>
                    <Text style={styles.faint}>▾</Text>
                  </Pressable>
                )}
                <View style={styles.rowWrap}>
                  {!isAuto ? (
                    <Pressable
                      style={styles.ghostBtn}
                      disabled={saving}
                      onPress={() => markSkip(label, !skipped)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: skipped }}
                    >
                      <Text style={styles.ghostBtnText}>{skipped ? 'בחר אדם' : 'לא מזהה'}</Text>
                    </Pressable>
                  ) : (
                    <Pressable
                      style={styles.ghostBtn}
                      disabled={saving}
                      onPress={() => {
                        setCorrecting((prev) => toggle(prev, label, false))
                        pickPerson(label, undefined)
                      }}
                      accessibilityRole="button"
                    >
                      <Text style={styles.ghostBtnText}>ביטול</Text>
                    </Pressable>
                  )}
                </View>
              </>
            ) : null}
          </View>
        )
      })}

      <Pressable
        style={[styles.primaryBtn, (answers.length === 0 || saving) && styles.disabled]}
        disabled={answers.length === 0 || saving}
        onPress={() => void save()}
        accessibilityRole="button"
      >
        <Text style={styles.primaryBtnText}>{answers.length > 1 ? `שמור זיהוי (${answers.length})` : 'שמור זיהוי'}</Text>
      </Pressable>
      {saving ? <Text style={styles.muted}>שומר ומעדכן את הסיכום…</Text> : null}
      {analysisFailed ? (
        <Text style={styles.warn} accessibilityRole="alert">
          הזיהוי נשמר, אבל עדכון הסיכום נכשל
        </Text>
      ) : null}
      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}

      <OptionPickerSheet
        visible={pickerFor !== null}
        title={pickerFor ? `מי זה ${pickerFor}?` : 'בחר אדם'}
        options={pickerOptions}
        selected={pickerFor && picks[pickerFor] ? [picks[pickerFor] as string] : []}
        searchPlaceholder="חיפוש אדם…"
        emptyText={directory.length === 0 ? 'טוען אנשים…' : 'לא נמצאו תוצאות'}
        onChange={(ids) => {
          if (pickerFor) pickPerson(pickerFor, ids[0])
        }}
        onClose={() => setPickerFor(null)}
      />
    </View>
  )
}

// ─── Full transcript ────────────────────────────────────────────────────────

/** Collapsed "תמלול מלא"; nothing is fetched until it is opened. */
export function RecordingTranscript({ token, recordingId }: { token: string; recordingId: string }) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<VoiceTranscript | null>(null)
  const [failed, setFailed] = useState(false)
  const [shown, setShown] = useState(TURNS_PAGE)

  const load = useCallback(async () => {
    try {
      setFailed(false)
      setData(await fetchVoiceTranscript(token, recordingId))
    } catch {
      setFailed(true)
    }
  }, [token, recordingId])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

  const pending = open && isVoicePending(data?.status)
  useEffect(() => {
    if (!pending) return
    const timer = setInterval(() => void load(), 4000)
    return () => clearInterval(timer)
  }, [pending, load])

  const turns = useMemo(() => (data ? groupTranscript(data.segments) : []), [data])
  const plain = useMemo(() => (data ? transcriptToPlainText(data.segments, data.text) : ''), [data])

  const body = () => {
    if (failed) {
      return (
        <View style={styles.block}>
          <Text style={styles.error} accessibilityRole="alert">
            לא ניתן לטעון את התמלול
          </Text>
          <Pressable style={styles.ghostBtn} onPress={() => void load()} accessibilityRole="button">
            <Text style={styles.ghostBtnText}>נסה שוב</Text>
          </Pressable>
        </View>
      )
    }
    if (!data) return <ActivityIndicator color={colors.accent} />
    if (isVoicePending(data.status)) return <Text style={styles.muted}>התמלול בעבודה…</Text>
    if (data.status === 'failed') return <Text style={styles.error}>{data.error ?? 'התמלול נכשל'}</Text>
    if (!plain) return <Text style={styles.muted}>אין תמלול להקלטה זו</Text>
    return (
      <View style={styles.block}>
        <Pressable
          style={styles.ghostBtn}
          onPress={() => void Share.share({ message: plain }).catch(() => undefined)}
          accessibilityRole="button"
        >
          <Text style={styles.ghostBtnText}>שתף / העתק תמלול</Text>
        </Pressable>
        {turns.length > 0 ? (
          <>
            {turns.slice(0, shown).map((turn, i) => (
              <View key={i} style={styles.turn}>
                <Text style={styles.turnSpeaker}>
                  {turn.speaker} <Text style={styles.turnTime}>{formatTimestamp(turn.startMs)}</Text>
                </Text>
                <Text style={styles.turnText} selectable>
                  {turn.text}
                </Text>
              </View>
            ))}
            {turns.length > shown ? (
              <Pressable style={styles.ghostBtn} onPress={() => setShown((n) => n + TURNS_PAGE)} accessibilityRole="button">
                <Text style={styles.ghostBtnText}>הצג עוד ({turns.length - shown})</Text>
              </Pressable>
            ) : null}
          </>
        ) : (
          <Text style={styles.turnText} selectable>
            {data.text}
          </Text>
        )}
      </View>
    )
  }

  return (
    <View style={styles.section}>
      <Pressable
        style={styles.linkBtn}
        onPress={() => setOpen((v) => !v)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        <Text style={styles.toggleText}>{open ? '▼' : '◀'} תמלול מלא</Text>
      </Pressable>
      {open ? body() : null}
    </View>
  )
}

// ─── Recent recordings ──────────────────────────────────────────────────────

function shortStamp(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** "הקלטות אחרונות" — tapping a row reopens that recording's result. */
export function RecentRecordings({
  token,
  activeId,
  refreshKey,
  onOpen,
}: {
  token: string
  activeId: string | null
  /** Changes whenever the list may be out of date (a new upload finished). */
  refreshKey?: string | number | null
  onOpen: (recordingId: string) => void
}) {
  const [items, setItems] = useState<MobileVoiceRecording[] | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    try {
      setFailed(false)
      setItems(await fetchRecentRecordings(token, 10))
    } catch {
      setFailed(true)
    }
  }, [token])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  // A recording still being transcribed changes status on its own: keep the pills honest.
  const anyPending = (items ?? []).some((r) => isVoicePending(r.status))
  useEffect(() => {
    if (!anyPending) return
    const timer = setInterval(() => void load(), 8000)
    return () => clearInterval(timer)
  }, [anyPending, load])

  return (
    <View style={styles.recent}>
      <Text style={styles.sectionLabel}>הקלטות אחרונות</Text>
      {failed && !items ? (
        <Pressable style={styles.linkBtn} onPress={() => void load()} accessibilityRole="button">
          <Text style={styles.link}>הטעינה נכשלה — נסה שוב</Text>
        </Pressable>
      ) : !items ? (
        <Text style={styles.muted}>טוען…</Text>
      ) : items.length === 0 ? (
        <Text style={styles.muted}>עוד אין הקלטות.</Text>
      ) : (
        items.map((r) => {
          const title = r.topic ?? (r.people.map((p) => p.name).join(', ') || r.meetingTitle || 'הקלטה')
          return (
            <Pressable
              key={r.id}
              style={({ pressed }) => [styles.recentRow, r.id === activeId && styles.recentRowActive, pressed && styles.pressed]}
              onPress={() => onOpen(r.id)}
              accessibilityRole="button"
              accessibilityLabel={`פתח הקלטה: ${title}`}
            >
              <View style={styles.recentText}>
                <Text style={styles.recentTitle} numberOfLines={1}>
                  {title}
                </Text>
                <Text style={styles.faint}>
                  {shortStamp(r.createdAt)} · {voiceClock(r.duration)}
                </Text>
              </View>
              <Text style={styles.pill}>{VOICE_STATUS_LABELS[r.status] ?? r.status}</Text>
            </Pressable>
          )
        })
      )}
    </View>
  )
}

const rtl = { textAlign: 'right' as const, writingDirection: 'rtl' as const }

const styles = StyleSheet.create({
  section: { gap: 10, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.navDivider },
  block: { gap: 10 },
  sectionLabel: { color: colors.textMuted, fontSize: 12, fontWeight: '600', ...rtl },
  muted: { color: colors.textMuted, fontSize: 13, lineHeight: 19, ...rtl },
  faint: { color: colors.textFaint, fontSize: 12, ...rtl },
  error: { color: colors.error, fontSize: 13, ...rtl },
  warn: { color: colors.warning, fontSize: 13, ...rtl },
  rowWrap: { flexDirection: 'row-reverse', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  speakerCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 8,
  },
  pill: {
    color: colors.textMuted,
    backgroundColor: colors.pill,
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 3,
    fontSize: 11,
    overflow: 'hidden',
    writingDirection: 'rtl',
  },
  pillAccent: { color: colors.accent, backgroundColor: colors.accent + '22' },
  quote: { color: colors.textMuted, fontSize: 13, lineHeight: 20, ...rtl },
  ghostBtn: {
    alignSelf: 'flex-end',
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ghostBtnText: { color: colors.text, fontSize: 13, fontWeight: '600', writingDirection: 'rtl' },
  linkBtn: { minHeight: 44, justifyContent: 'center' },
  link: { color: colors.accent, fontSize: 13, fontWeight: '600', ...rtl },
  toggleText: { color: colors.textMuted, fontSize: 14, fontWeight: '600', ...rtl },
  select: {
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    paddingHorizontal: 12,
    minHeight: 46,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
  },
  selectText: { flex: 1, color: colors.text, fontSize: 15, ...rtl },
  selectPlaceholder: { color: colors.textFaint },
  primaryBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.button,
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  primaryBtnText: { color: colors.bg, fontSize: 15, fontWeight: '700', writingDirection: 'rtl' },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.75 },
  turn: { gap: 2 },
  turnSpeaker: { color: colors.textMuted, fontSize: 12, fontWeight: '700', ...rtl },
  turnTime: { fontWeight: '400', fontVariant: ['tabular-nums'] },
  turnText: { color: colors.text, fontSize: 14, lineHeight: 22, ...rtl },
  recent: { gap: 8 },
  recentRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    minHeight: 52,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: colors.surfaceCard,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  recentRowActive: { borderColor: colors.accent },
  recentText: { flex: 1, gap: 2 },
  recentTitle: { color: colors.text, fontSize: 14, fontWeight: '500', ...rtl },
})
