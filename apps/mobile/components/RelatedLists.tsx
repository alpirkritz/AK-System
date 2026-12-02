import { useState } from 'react'
import { Alert, Linking, Pressable, StyleSheet, View } from 'react-native'
import { Text } from './Text'
import type { MobileMeetingNote, MobileRelatedMeeting } from '../lib/data-people'
import { shortDateLabel } from '../lib/people-helpers'
import { colors, radius } from '../lib/theme'

/** Meeting rows that open the meeting; shared by the person and project screens. */
export function RelatedMeetingRows({
  meetings,
  onOpen,
}: {
  meetings: MobileRelatedMeeting[]
  onOpen: (meetingId: string) => void
}) {
  return (
    <View>
      {meetings.map((m) => (
        <Pressable
          key={m.id}
          onPress={() => onOpen(m.id)}
          style={({ pressed }) => [styles.meetingRow, pressed && styles.pressed]}
          accessibilityRole="link"
          accessibilityLabel={`פגישה ${m.title}`}
        >
          <Text style={styles.meetingTitle} numberOfLines={2}>{m.title}</Text>
          <Text style={styles.meetingMeta}>
            {shortDateLabel(m.date)}
            {m.time ? ` · ${m.time}` : ''}
            {m.recurring ? ' · ↻' : ''}
          </Text>
        </Pressable>
      ))}
    </View>
  )
}

function openUrl(url: string) {
  void Linking.openURL(url).catch(() => Alert.alert('שגיאה', 'לא ניתן לפתוח את הקישור'))
}

/** Meeting summaries: title opens the meeting, the body unfolds, Notion opens in the browser. */
export function MeetingNotesList({
  notes,
  onOpenMeeting,
}: {
  notes: MobileMeetingNote[]
  onOpenMeeting: (meetingId: string) => void
}) {
  const [openId, setOpenId] = useState<string | null>(null)
  return (
    <View style={styles.notes}>
      {notes.map((note) => {
        const open = openId === note.id
        const body = (open ? note.bodyText || note.snippet : note.snippet) ?? ''
        const meetingId = note.meetingId
        const notionUrl = note.notionUrl
        return (
          <View key={note.id} style={styles.note}>
            <Pressable
              onPress={() => setOpenId(open ? null : note.id)}
              style={styles.noteHead}
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
            >
              <Text style={styles.noteTitle} numberOfLines={open ? undefined : 2}>
                {note.title || 'סיכום ישיבה'}
              </Text>
              {note.date ? <Text style={styles.meetingMeta}>{shortDateLabel(note.date)}</Text> : null}
            </Pressable>
            {body ? (
              <Text style={styles.noteBody} numberOfLines={open ? undefined : 3}>{body}</Text>
            ) : null}
            {meetingId || notionUrl ? (
              <View style={styles.noteLinks}>
                {meetingId ? (
                  <Pressable
                    onPress={() => onOpenMeeting(meetingId)}
                    style={styles.linkHit}
                    accessibilityRole="link"
                  >
                    <Text style={styles.link}>לפגישה ›</Text>
                  </Pressable>
                ) : null}
                {notionUrl ? (
                  <Pressable
                    onPress={() => openUrl(notionUrl)}
                    style={styles.linkHit}
                    accessibilityRole="link"
                  >
                    <Text style={styles.link}>פתח ב-Notion ↗</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  meetingRow: {
    minHeight: 48,
    justifyContent: 'center',
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: 2,
  },
  pressed: { opacity: 0.7 },
  meetingTitle: { color: colors.text, fontSize: 14, fontWeight: '500', textAlign: 'right', writingDirection: 'rtl' },
  meetingMeta: { color: colors.textFaint, fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
  notes: { gap: 8 },
  note: {
    backgroundColor: colors.surfaceCard,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.card,
    padding: 12,
    gap: 4,
  },
  noteHead: { minHeight: 44, justifyContent: 'center', gap: 2 },
  noteTitle: { color: colors.text, fontSize: 14, fontWeight: '600', textAlign: 'right', writingDirection: 'rtl' },
  noteBody: { color: colors.textMuted, fontSize: 13, lineHeight: 19, textAlign: 'right', writingDirection: 'rtl' },
  noteLinks: { flexDirection: 'row-reverse', gap: 16 },
  linkHit: { minHeight: 44, justifyContent: 'center' },
  link: { color: colors.accent, fontSize: 13, writingDirection: 'rtl' },
})
