import { useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { Text } from './Text'
import { useAuth } from '../lib/auth'
import { fetchCommitmentContext, type CommitmentContextMessage } from '../lib/data-secondary'
import { clockLabel } from '../lib/secondary-format'
import { colors, radius } from '../lib/theme'

/**
 * "הצג הקשר": the messages around the one a commitment came from. Collapsed by default;
 * fetched only when first opened (web: components/commitments/CommitmentContext.tsx).
 */
export function CommitmentContextToggle({ commitmentId }: { commitmentId: string }) {
  const { token } = useAuth()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [messages, setMessages] = useState<CommitmentContextMessage[] | null>(null)

  const load = async () => {
    if (!token) return
    setLoading(true)
    setFailed(false)
    try {
      const res = await fetchCommitmentContext(token, commitmentId)
      setMessages(res.messages)
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }

  const toggle = () => {
    const next = !open
    setOpen(next)
    if (next && messages === null && !loading) void load()
  }

  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={toggle}
        style={styles.toggle}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        <Text style={styles.toggleText}>{open ? 'הסתר הקשר' : 'הצג הקשר'}</Text>
      </Pressable>
      {open ? (
        <View style={styles.box}>
          {loading ? (
            <Text style={styles.faint}>טוען הקשר…</Text>
          ) : failed ? (
            <Pressable onPress={() => void load()} accessibilityRole="button">
              <Text style={styles.faint}>לא הצלחנו לטעון את ההקשר. נסה שוב</Text>
            </Pressable>
          ) : !messages || messages.length === 0 ? (
            <Text style={styles.faint}>ההודעות המקוריות כבר לא נשמרות.</Text>
          ) : (
            messages.map((m) => (
              <Text key={m.id} style={[styles.message, m.isSource && styles.source]}>
                <Text style={styles.faint}>{clockLabel(m.ts)} </Text>
                <Text style={styles.speaker}>{m.speaker}: </Text>
                {m.text}
              </Text>
            ))
          )}
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { marginTop: 2 },
  toggle: { minHeight: 32, justifyContent: 'center', alignSelf: 'flex-end' },
  toggleText: { color: colors.textNav, fontSize: 12, writingDirection: 'rtl' },
  box: {
    marginTop: 4,
    gap: 4,
    borderWidth: 1,
    borderColor: colors.navDivider,
    backgroundColor: colors.surface,
    borderRadius: radius.button,
    padding: 8,
  },
  message: { color: colors.textMuted, fontSize: 12, lineHeight: 18, textAlign: 'right', writingDirection: 'rtl' },
  source: { color: colors.text },
  speaker: { fontWeight: '600' },
  faint: { color: colors.textFaint, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
})
