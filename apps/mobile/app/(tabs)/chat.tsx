import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter, type Href } from 'expo-router'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native'
import { Text, TextInput } from '../../components/Text'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  AgentPickerSheet,
  GENERAL_AGENT_ID,
} from '../../components/AgentPickerSheet'
import type { ChatMessage } from '../../lib/api'
import {
  fetchAgentHistory,
  fetchAgents,
  fetchChatHistory,
  sendAgentMessage,
  sendChatMessage,
} from '../../lib/api'
import { useAuth } from '../../lib/auth'
import { syncPushToken } from '../../lib/notifications'
import { SELECTED_AGENT_KEY, storage } from '../../lib/storage'
import { Settings } from 'lucide-react-native'
import { colors, layout, radius } from '../../lib/theme'

const HUGO_AGENT_ID = '01_Hugo_orchestrator'

const ENGINE_LABEL: Record<string, string> = { gemini: 'Gemini', cursor: 'Cursor SDK' }

function formatTime(iso: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })
}

/** Where a message came from, when it was not typed in the app (same tags as the web). */
function sourceTag(source?: string | null): string | null {
  if (source === 'telegram') return 'Telegram'
  if (source === 'whatsapp') return 'WhatsApp'
  if (source === 'cron') return 'מערכת'
  return null
}

type Row = ChatMessage | { id: string; role: 'typing'; content: string; createdAt: string }

export default function ChatScreen() {
  const { token } = useAuth()
  const router = useRouter()
  const navigation = useNavigation()
  const insets = useSafeAreaInsets()
  const { width } = useWindowDimensions()
  const listRef = useRef<FlatList<Row>>(null)
  const { message: messageParam, agent: agentParam, prompt: promptParam } = useLocalSearchParams<{
    message?: string
    agent?: string
    prompt?: string
  }>()
  const deepLinkHandled = useRef<string | null>(null)
  const promptHandled = useRef<string | null>(null)

  const [selectedId, setSelectedId] = useState(GENERAL_AGENT_ID)
  const [agents, setAgents] = useState<Array<{ id: string; name: string; role: string }>>([])
  const [engine, setEngine] = useState('gemini')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [messages, setMessages] = useState<Row[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pushNotice, setPushNotice] = useState<string | null>(null)
  const hasLoadedHistoryOnce = useRef(false)

  const contentWidth = Math.min(width - 24, layout.maxContentWidth)
  const isGeneral = selectedId === GENERAL_AGENT_ID
  const listData = useMemo(() => [...messages].reverse(), [messages])

  // The general chat IS Hugo (same as the web): show his configured name.
  const hugoName = agents.find((a) => a.id === HUGO_AGENT_ID)?.name ?? 'הוגו'
  const selectedName = isGeneral
    ? hugoName
    : (agents.find((a) => a.id === selectedId)?.name ?? 'סוכן')

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () =>
        !isGeneral ? (
          <Pressable
            onPress={() => router.push(`/agent/${selectedId}` as Href)}
            hitSlop={10}
            style={styles.headerBtn}
            accessibilityRole="button"
            accessibilityLabel="הגדרות סוכן"
          >
            <Settings size={20} strokeWidth={2} color={colors.textMuted} />
          </Pressable>
        ) : undefined,
    })
  }, [navigation, router, selectedId, isGeneral])

  useEffect(() => {
    if (!token) return
    fetchAgents(token)
      .then(({ agents: list, engine: eng }) => {
        setAgents(list)
        setEngine(eng)
      })
      .catch(() => {
        // Agent list is optional for general chat.
      })
  }, [token])

  useEffect(() => {
    let cancelled = false
    async function initSelection() {
      if (agentParam?.trim()) {
        setSelectedId(agentParam.trim())
        await storage.setItem(SELECTED_AGENT_KEY, agentParam.trim())
        return
      }
      const saved = await storage.getItem(SELECTED_AGENT_KEY)
      if (!cancelled && saved) setSelectedId(saved)
    }
    void initSelection()
    return () => {
      cancelled = true
    }
  }, [agentParam])

  const onSelectAgent = async (id: string) => {
    setSelectedId(id)
    await storage.setItem(SELECTED_AGENT_KEY, id)
  }

  const sendingRef = useRef(false)
  sendingRef.current = sending

  const loadHistory = useCallback(
    async (mode: 'initial' | 'silent' = 'initial') => {
      if (!token) return
      const silent = mode === 'silent'
      if (!silent) {
        setLoading(true)
        setError(null)
      }
      try {
        const rows = isGeneral
          ? await fetchChatHistory(token)
          : await fetchAgentHistory(token, selectedId)
        // A background refresh must not replace the optimistic bubble of a send in flight.
        if (silent && sendingRef.current) return
        setMessages(rows)
        hasLoadedHistoryOnce.current = true
      } catch (err) {
        // Background refreshes fail quietly: they must not hide a send error or nag while offline.
        if (!silent) setError(err instanceof Error ? err.message : 'טעינת היסטוריה נכשלה')
      } finally {
        setLoading(false)
      }
    },
    [token, selectedId, isGeneral],
  )

  // Switching agent (or the initial mount) always shows the loading state.
  useEffect(() => {
    hasLoadedHistoryOnce.current = false
    void loadHistory('initial')
  }, [loadHistory])

  // Refetch quietly on every focus too — must not reset the in-progress
  // compose text (`input`, untouched here) or flash the full loading state.
  useFocusEffect(
    useCallback(() => {
      if (!token || !hasLoadedHistoryOnce.current) return
      void loadHistory('silent')
    }, [token, loadHistory]),
  )

  // Messages also arrive from WhatsApp, Telegram and scheduled agents: poll
  // while the screen is focused, like the web chat. Skipped mid-send so the
  // optimistic bubble and typing indicator are not replaced.
  useFocusEffect(
    useCallback(() => {
      if (!token) return
      const interval = setInterval(() => {
        if (hasLoadedHistoryOnce.current && !sendingRef.current) void loadHistory('silent')
      }, 15000)
      return () => clearInterval(interval)
    }, [token, loadHistory]),
  )

  useEffect(() => {
    if (!token) return
    syncPushToken(token)
      .then((registered) => {
        setPushNotice(registered ? null : 'התראות לא פעילות — הפעל אותן בהגדרות')
      })
      .catch((err) => {
        console.warn('[aro] push token sync failed:', err)
        setPushNotice('רישום התראות נכשל — נסה שוב מההגדרות')
      })
  }, [token])

  const pendingDeepLinkIndex = (() => {
    if (!messageParam || deepLinkHandled.current === messageParam) return null
    const index = listData.findIndex((m) => m.id === messageParam)
    return index >= 0 ? index : null
  })()

  const settleDeepLink = useCallback(() => {
    if (pendingDeepLinkIndex == null || !messageParam) return
    deepLinkHandled.current = messageParam
    listRef.current?.scrollToIndex({
      index: pendingDeepLinkIndex,
      animated: true,
      viewPosition: 0.5,
    })
  }, [messageParam, pendingDeepLinkIndex])

  const onSend = async (textOverride?: string) => {
    const text = textOverride ?? input.trim()
    if (!text || !token || sending) return

    if (!textOverride) setInput('')
    setSending(true)
    setError(null)

    const optimistic: Row = {
      id: `local-${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    }
    setMessages((prev) => [
      ...prev,
      optimistic,
      { id: 'typing', role: 'typing', content: '', createdAt: '' },
    ])

    try {
      const assistant: Row = isGeneral
        ? await sendChatMessage(token, text).then(({ assistantMessage }) => ({
            id: `assistant-${Date.now()}`,
            role: 'assistant' as const,
            content: assistantMessage,
            createdAt: new Date().toISOString(),
          }))
        : await sendAgentMessage(token, selectedId, text).then(
            ({ assistantMessage, engine: eng }) => {
              setEngine(eng)
              return {
                id: `assistant-${Date.now()}`,
                role: 'assistant' as const,
                content: assistantMessage,
                createdAt: new Date().toISOString(),
              }
            },
          )

      setMessages((prev) => [...prev.filter((m) => m.role !== 'typing'), assistant])
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.role !== 'typing'))
      setError(err instanceof Error ? err.message : 'שליחה נכשלה')
    } finally {
      setSending(false)
    }
  }

  // Handles ?prompt=focus — auto-sends the Hugo focus question once chat is ready.
  // Placed after onSend so the closure captures the initialized reference.
  useEffect(() => {
    if (promptParam !== 'focus') return
    if (promptHandled.current === 'focus') return
    // Wait until the initial load has settled (either messages loaded or load finished).
    if (listData.length === 0 && loading) return
    promptHandled.current = 'focus'
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    router.replace('/(tabs)/chat' as any)
    void onSend('סכם מה חשוב עכשיו, למה, ומה הצעד הבא')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promptParam, listData.length, loading])

  const renderItem = ({ item }: { item: Row }) => {
    if (item.role === 'typing') {
      return (
        <View style={[styles.row, styles.rowAssistant]}>
          <View style={[styles.bubble, styles.bubbleAssistant, { maxWidth: contentWidth * 0.85 }]}>
            <ActivityIndicator color={colors.accent} size="small" />
          </View>
        </View>
      )
    }

    const isUser = item.role === 'user'
    const isLinked = !!messageParam && item.id === messageParam
    return (
      <View style={[styles.row, isUser ? styles.rowUser : styles.rowAssistant]}>
        <View
          style={[
            styles.bubble,
            isUser ? styles.bubbleUser : styles.bubbleAssistant,
            isLinked && styles.bubbleLinked,
            { maxWidth: contentWidth * 0.85 },
          ]}
        >
          {sourceTag((item as { source?: string | null }).source) ? (
            <Text style={[styles.sourceTag, isUser && styles.onUser]}>
              {sourceTag((item as { source?: string | null }).source)}
            </Text>
          ) : null}
          <Text style={[styles.messageText, isUser && styles.messageTextUser]}>{item.content}</Text>
          {formatTime(item.createdAt) ? (
            <Text style={[styles.time, isUser && styles.onUser]}>{formatTime(item.createdAt)}</Text>
          ) : null}
        </View>
      </View>
    )
  }

  const composerPad = Math.max(insets.bottom, 8)

  return (
    <View style={styles.flex}>
      <Pressable
        style={styles.agentBar}
        onPress={() => setPickerOpen(true)}
        accessibilityRole="button"
        accessibilityLabel="בחר עוזר"
      >
        <Text style={styles.agentBarText}>
          מדבר עם {selectedName} · {ENGINE_LABEL[engine] ?? engine}
        </Text>
        <Text style={styles.agentBarChevron}>▾</Text>
      </Pressable>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.accent} />
        </View>
      ) : (
        <FlatList
          key={selectedId}
          ref={listRef}
          inverted
          data={listData}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          onContentSizeChange={settleDeepLink}
          onLayout={settleDeepLink}
          onScrollToIndexFailed={({ index }) => {
            listRef.current?.scrollToOffset({ offset: index * 96, animated: false })
            setTimeout(() => {
              listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.5 })
            }, 80)
          }}
        />
      )}

      {error ? <Text style={styles.error}>{error}</Text> : null}

      {pushNotice ? (
        <Pressable onPress={() => router.push('/settings/developer' as Href)}>
          <Text style={styles.pushNotice}>{pushNotice}</Text>
        </Pressable>
      ) : null}

      <View style={[styles.composer, { paddingBottom: composerPad }]}>
        <TextInput
          style={styles.input}
          value={input}
          onChangeText={setInput}
          placeholder="כתוב הודעה..."
          placeholderTextColor={colors.textMuted}
          multiline
          textAlign="right"
          editable={!sending}
        />
        <Pressable
          style={[styles.sendBtn, (!input.trim() || sending) && styles.sendBtnDisabled]}
          onPress={() => void onSend()}
          disabled={!input.trim() || sending}
        >
          <Text style={styles.sendText}>שלח</Text>
        </Pressable>
      </View>

      <AgentPickerSheet
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        agents={agents}
        selectedId={selectedId}
        onSelect={(id) => void onSelectAgent(id)}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  headerBtn: { paddingHorizontal: 12, minHeight: 44, justifyContent: 'center' },
  headerIcon: { fontSize: 20 },
  agentBar: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
    minHeight: 44,
  },
  agentBarText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '500',
    textAlign: 'right',
    writingDirection: 'rtl',
    flex: 1,
  },
  agentBarChevron: { color: colors.textMuted, fontSize: 14, paddingHorizontal: 4 },
  list: {
    paddingHorizontal: 12,
    paddingVertical: 12,
    flexGrow: 1,
  },
  row: {
    marginBottom: 10,
    flexDirection: 'row',
  },
  rowUser: { justifyContent: 'flex-end' },
  rowAssistant: { justifyContent: 'flex-start' },
  bubble: {
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  bubbleUser: {
    backgroundColor: colors.accent,
    borderBottomRightRadius: 4,
  },
  bubbleAssistant: {
    backgroundColor: colors.surfaceHover,
    borderBottomLeftRadius: 4,
  },
  bubbleLinked: {
    borderWidth: 2,
    borderColor: colors.text,
  },
  messageTextUser: { color: '#0a1120' },
  sourceTag: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '500',
    textAlign: 'right',
    marginBottom: 2,
  },
  time: { color: '#5a688c', fontSize: 10, marginTop: 4, textAlign: 'right' },
  onUser: { color: 'rgba(10,17,32,0.5)' },
  messageText: {
    color: colors.text,
    fontSize: 15,
    lineHeight: 23,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  composer: {
    flexDirection: 'row-reverse',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
  },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 120,
    backgroundColor: colors.surfaceHover,
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 16,
  },
  sendBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.button,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  sendBtnDisabled: { opacity: 0.4 },
  sendText: { color: colors.bg, fontWeight: '600', fontSize: 15 },
  error: {
    color: colors.error,
    textAlign: 'center',
    padding: 8,
    writingDirection: 'rtl',
  },
  pushNotice: {
    color: colors.textMuted,
    fontSize: 12,
    textAlign: 'center',
    paddingHorizontal: 12,
    paddingBottom: 6,
    textDecorationLine: 'underline',
    writingDirection: 'rtl',
  },
})
