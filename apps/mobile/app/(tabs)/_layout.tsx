import { Tabs, usePathname, useRouter, type Href } from 'expo-router'
import { useEffect, useState } from 'react'
import { Keyboard, Pressable, StyleSheet, View, type ColorValue } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  Bell,
  BookMarked,
  CalendarCheck,
  ChevronRight,
  LayoutDashboard,
  ListChecks,
  MessageSquarePlus,
  MoreHorizontal,
  Plus,
  Sparkles,
  type LucideIcon,
} from 'lucide-react-native'
import { Text } from '../../components/Text'
import { Avatar } from '../../components/Avatar'
import { KeyboardSafe } from '../../components/KeyboardSafe'
import { useAuth } from '../../lib/auth'
import { useUnread } from '../../lib/unread'
import { colors, fonts } from '../../lib/theme'

/** Same lucide icons as the web's bottom bar (DashboardLayout MOBILE_TABS). */
function TabIcon({ icon: Icon, color }: { icon: LucideIcon; color: ColorValue }) {
  return <Icon size={20} strokeWidth={2} color={color as string} />
}

function BackButton() {
  const router = useRouter()
  return (
    <Pressable
      onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
      hitSlop={10}
      style={styles.headerLeft}
      accessibilityRole="button"
      accessibilityLabel="חזרה"
    >
      <ChevronRight size={26} strokeWidth={2} color={colors.accent} />
    </Pressable>
  )
}

const HIDDEN_SCREENS: { name: string; title: string }[] = [
  { name: 'notifications', title: 'התראות' },
  { name: 'people', title: 'אנשים' },
  { name: 'relationships', title: 'קשרים' },
  { name: 'reading-list', title: 'רשימת קריאה' },
  { name: 'commitments', title: 'התחייבויות לאישור' },
  { name: 'waiting', title: 'חייבים לי' },
  { name: 'record', title: 'הקלטת שיחה' },
  { name: 'import-recording', title: 'ייבוא הקלטה' },
  { name: 'agents', title: 'סוכנים' },
  { name: 'projects', title: 'פרויקטים' },
  { name: 'calendar', title: 'יומן' },
  { name: 'finance', title: 'פיננסים' },
  { name: 'memory', title: 'זיכרון' },
  { name: 'updates', title: 'עדכונים' },
  { name: 'settings/notifications', title: 'העדפות התראות' },
  { name: 'settings/dashboard', title: 'דשבורד' },
  { name: 'settings/developer', title: 'מפתחים' },
  { name: 'settings/workspaces', title: 'עולמות' },
  { name: 'settings/meeting-types', title: 'סוגי פגישות' },
  { name: 'settings/voice-print', title: 'זיהוי קולי אוטומטי' },
]

function HeaderButtons() {
  const router = useRouter()
  const { count } = useUnread()
  const badge = count > 99 ? '99+' : count > 0 ? String(count) : null

  return (
    <View style={styles.headerGroup}>
      <Pressable
        onPress={() => router.push('/reading-list' as Href)}
        hitSlop={10}
        style={styles.headerBtn}
        accessibilityRole="button"
        accessibilityLabel="רשימת קריאה"
      >
        <BookMarked size={20} strokeWidth={2} color={colors.textMuted} />
      </Pressable>
      <Pressable
        onPress={() => router.push('/notifications')}
        hitSlop={10}
        style={styles.headerBtn}
        accessibilityRole="button"
        accessibilityLabel={badge ? `התראות, ${badge} לא נקראו` : 'התראות'}
      >
        <Bell size={20} strokeWidth={2} color={colors.textMuted} />
        {badge ? (
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{badge}</Text>
          </View>
        ) : null}
      </Pressable>
    </View>
  )
}

/** Screens where a floating "add task" would sit on top of a composer or a form. */
const FAB_HIDDEN = ['/tasks', '/meetings', '/people', '/chat', '/agents', '/record', '/import-recording', '/settings']

/**
 * Global quick-add, like the web's "הוסף משימה" FAB: one tap from anywhere to a new task.
 * Hidden while typing and on screens that own the bottom edge.
 */
function QuickAddFab() {
  const router = useRouter()
  const pathname = usePathname()
  const insets = useSafeAreaInsets()
  const [keyboardOpen, setKeyboardOpen] = useState(false)

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboardOpen(true))
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardOpen(false))
    return () => {
      show.remove()
      hide.remove()
    }
  }, [])

  if (keyboardOpen || FAB_HIDDEN.some((prefix) => pathname.startsWith(prefix))) return null

  return (
    <>
      <Pressable
        onPress={() => router.push('/topic/new' as Href)}
        style={({ pressed }) => [
          styles.fabMini,
          { bottom: insets.bottom + 49 + 16 + 52 + 10 },
          pressed && styles.fabMiniPressed,
        ]}
        accessibilityRole="button"
        accessibilityLabel="נושא לפגישה הבאה"
        hitSlop={6}
      >
        <MessageSquarePlus size={20} strokeWidth={2.25} color={colors.accent} />
      </Pressable>
      <Pressable
        onPress={() => router.push('/task/new' as Href)}
        style={({ pressed }) => [
          styles.fab,
          { bottom: insets.bottom + 49 + 16 },
          pressed && styles.fabPressed,
        ]}
        accessibilityRole="button"
        accessibilityLabel="הוסף משימה"
      >
        <Plus size={24} strokeWidth={2.5} color={colors.bg} />
      </Pressable>
    </>
  )
}

export default function TabsLayout() {
  const router = useRouter()
  const { user } = useAuth()

  return (
    <KeyboardSafe style={styles.tabs}>
    <Tabs
      backBehavior="fullHistory"
      screenOptions={{
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.textFaint,
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopColor: colors.navDivider,
        },
        // The bar stays in the layout. KeyboardSafe around this navigator
        // lifts the bar and the screen together, so the field stays visible.
        tabBarHideOnKeyboard: false,
        tabBarLabelStyle: { fontSize: 10, fontWeight: '500', fontFamily: fonts.family },
        headerStyle: { backgroundColor: colors.bg },
        headerTintColor: colors.text,
        headerTitleStyle: { fontWeight: '700', fontFamily: fonts.family },
        headerShadowVisible: false,
        headerRight: () => <HeaderButtons />,
        headerLeft: () => (
          <View style={styles.headerLeft}>
            <Avatar
              name={user?.name ?? user?.email}
              onPress={() => router.push('/account' as Href)}
            />
          </View>
        ),
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'דשבורד',
          tabBarLabel: 'דשבורד',
          tabBarIcon: ({ color }) => <TabIcon icon={LayoutDashboard} color={color} />,
        }}
      />
      <Tabs.Screen
        name="meetings"
        options={{
          title: 'פגישות',
          tabBarLabel: 'פגישות',
          tabBarIcon: ({ color }) => <TabIcon icon={CalendarCheck} color={color} />,
        }}
      />
      <Tabs.Screen
        name="tasks"
        options={{
          title: 'משימות',
          tabBarLabel: 'משימות',
          tabBarIcon: ({ color }) => <TabIcon icon={ListChecks} color={color} />,
        }}
      />
      <Tabs.Screen
        name="chat"
        options={{
          title: 'עוזר',
          tabBarLabel: 'עוזר',
          tabBarIcon: ({ color }) => <TabIcon icon={Sparkles} color={color} />,
        }}
      />
      <Tabs.Screen
        name="more"
        options={{
          title: 'עוד',
          tabBarLabel: 'עוד',
          tabBarIcon: ({ color }) => <TabIcon icon={MoreHorizontal} color={color} />,
        }}
      />
      {HIDDEN_SCREENS.map((screen) => (
        <Tabs.Screen
          key={screen.name}
          name={screen.name}
          options={{
            href: null,
            title: screen.title,
            headerLeft: () => <BackButton />,
          }}
        />
      ))}
    </Tabs>
    <QuickAddFab />
    </KeyboardSafe>
  )
}

const styles = StyleSheet.create({
  tabs: { flex: 1, backgroundColor: colors.bg },
  fab: {
    position: 'absolute',
    left: 16,
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
    borderWidth: 1,
    borderColor: 'rgba(45,212,191,0.35)',
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 6 },
  },
  fabMini: {
    position: 'absolute',
    left: 22,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceHover,
    borderWidth: 1,
    borderColor: colors.border,
    elevation: 5,
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
  },
  fabMiniPressed: { transform: [{ scale: 0.95 }], backgroundColor: colors.surfaceRaised },
  fabPressed: { transform: [{ scale: 0.95 }], backgroundColor: colors.goldDim },
  headerGroup: { flexDirection: 'row-reverse', alignItems: 'center' },
  headerLeft: { paddingHorizontal: 8 },
  backChevron: { color: colors.accent, fontSize: 32, lineHeight: 34, fontWeight: '400' },
  headerBtn: {
    paddingHorizontal: 12,
    minHeight: 44,
    justifyContent: 'center',
    position: 'relative',
  },
  headerIcon: { fontSize: 20 },
  badge: {
    position: 'absolute',
    top: 2,
    left: 4,
    backgroundColor: colors.badge,
    borderRadius: 9,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: '#fff', fontSize: 10, fontWeight: '700' },
})
