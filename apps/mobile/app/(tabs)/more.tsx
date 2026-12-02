import Constants from 'expo-constants'
import { useRouter, type Href } from 'expo-router'
import {
  Bell,
  BookMarked,
  Bot,
  Brain,
  CalendarDays,
  FileAudio,
  FolderKanban,
  Gauge,
  HandCoins,
  Handshake,
  HeartHandshake,
  LayoutGrid,
  Mic,
  Newspaper,
  SlidersHorizontal,
  Tags,
  Users,
  Wallet,
  Wrench,
  AudioLines,
  type LucideIcon,
} from 'lucide-react-native'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { ListRow } from '../../components/ListRow'
import { SectionHeader } from '../../components/SectionHeader'
import { Text } from '../../components/Text'
import { colors, radius } from '../../lib/theme'

type MoreEntry = {
  icon: LucideIcon
  label: string
  route: Href
}

/**
 * Same destinations, order and icons as the web's "עוד" drawer
 * (apps/web/src/components/DashboardLayout.tsx MORE_ITEMS), laid out as its 3-column grid.
 * "ייבוא הקלטה" is phone-only and comes last.
 */
const AREAS: MoreEntry[] = [
  { icon: Users, label: 'אנשים', route: '/people' as Href },
  { icon: HeartHandshake, label: 'קשרים', route: '/relationships' as Href },
  { icon: Handshake, label: 'התחייבויות', route: '/commitments' as Href },
  { icon: HandCoins, label: 'חייבים לי', route: '/waiting' as Href },
  { icon: Mic, label: 'הקלטות', route: '/record' as Href },
  { icon: FolderKanban, label: 'פרויקטים', route: '/projects' as Href },
  { icon: CalendarDays, label: 'יומן', route: '/calendar' as Href },
  { icon: Wallet, label: 'פיננסים', route: '/finance' as Href },
  { icon: Newspaper, label: 'עדכונים', route: '/updates' as Href },
  { icon: BookMarked, label: 'רשימת קריאה', route: '/reading-list' as Href },
  { icon: Bot, label: 'סוכנים', route: '/agents' as Href },
  { icon: Brain, label: 'זיכרון', route: '/memory' as Href },
  { icon: Bell, label: 'התראות', route: '/notifications' as Href },
  { icon: FileAudio, label: 'ייבוא הקלטה', route: '/import-recording' as Href },
]

const SETTINGS: MoreEntry[] = [
  { icon: Bell, label: 'העדפות התראות', route: '/settings/notifications' as Href },
  { icon: Gauge, label: 'דשבורד', route: '/settings/dashboard' as Href },
  { icon: LayoutGrid, label: 'עולמות', route: '/settings/workspaces' as Href },
  { icon: Tags, label: 'סוגי פגישות', route: '/settings/meeting-types' as Href },
  { icon: Wrench, label: 'מפתחים', route: '/settings/developer' as Href },
  { icon: AudioLines, label: 'זיהוי קולי אוטומטי', route: '/settings/voice-print' as Href },
]

export default function MoreScreen() {
  const router = useRouter()
  const version = Constants.expoConfig?.version

  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.content}>
      <View style={styles.grid}>
        {AREAS.map((entry) => {
          const Icon = entry.icon
          return (
            <Pressable
              key={entry.label}
              onPress={() => router.push(entry.route)}
              accessibilityRole="button"
              accessibilityLabel={entry.label}
              style={({ pressed }) => [styles.tile, pressed && styles.tilePressed]}
            >
              <Icon size={22} strokeWidth={2} color={colors.textMuted} />
              <Text style={styles.tileLabel} numberOfLines={1}>
                {entry.label}
              </Text>
            </Pressable>
          )
        })}
      </View>

      <SectionHeader title="הגדרות" style={styles.section} />
      <View style={styles.group}>
        {SETTINGS.map((entry) => {
          const Icon = entry.icon
          return (
            <ListRow
              key={entry.label}
              icon={<Icon size={18} strokeWidth={2} color={colors.textNav} />}
              label={entry.label}
              onPress={() => router.push(entry.route)}
            />
          )
        })}
        <ListRow
          icon={<SlidersHorizontal size={18} strokeWidth={2} color={colors.textNav} />}
          label="החשבון שלי"
          onPress={() => router.push('/account' as Href)}
        />
      </View>

      {version ? <Text style={styles.version}>ARO {version}</Text> : null}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  content: { paddingBottom: 32 },
  grid: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    margin: 12,
    padding: 8,
    rowGap: 8,
    borderRadius: radius.sheet,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  tile: {
    width: '33.333%',
    minHeight: 68,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 12,
    paddingHorizontal: 4,
    borderRadius: 12,
  },
  tilePressed: { backgroundColor: colors.surfaceRaised },
  tileLabel: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '500',
    textAlign: 'center',
    writingDirection: 'rtl',
  },
  section: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8 },
  group: {
    marginHorizontal: 12,
    borderRadius: radius.card,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
  },
  version: {
    marginTop: 16,
    textAlign: 'center',
    color: '#4d5b7d',
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
})
