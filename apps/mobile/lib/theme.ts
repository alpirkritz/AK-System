export const colors = {
  bg: '#0e1626',
  surface: '#16233b',
  surfaceCard: '#1a2740',
  /** Input background / hovered surface (web `--surface-hover`). */
  surfaceHover: '#1d2b46',
  /** Active nav item, secondary button (web `--surface-raised`). */
  surfaceRaised: '#223052',
  /** Neutral pill background. */
  pill: '#29395d',
  border: '#2f4368',
  borderStrong: '#3a507d',
  /** Divider above the tab bar / between nav groups. */
  navDivider: '#22314f',
  // `gold` kept as the accent key for backward compat; value is now turquoise.
  gold: '#2dd4bf',
  goldDim: '#14b8a6',
  accent: '#2dd4bf',
  coral: '#fb7185',
  success: '#34d399',
  info: '#38bdf8',
  warning: '#fbbf24',
  text: '#eef3fb',
  textMuted: '#97a4c2',
  /** Web `--text-muted`: labels, section titles, inactive tabs. */
  textFaint: '#647399',
  /** Web nav / ghost button / chip text. */
  textNav: '#7a89ab',
  danger: '#7f1d1d',
  dangerBorder: '#991b1b',
  dangerText: '#fecaca',
  badge: '#dc2626',
  userBubble: '#14324a',
  assistantBubble: '#1a2740',
  error: '#fb7185',
}

/** Same typeface as the web (`--font-heebo`). Registered natively by the expo-font plugin. */
export const fonts = {
  family: 'Heebo',
}

/** Corner radii, matching the web's `.card` / `.btn` / `.input` / `.pill` / `.modal`. */
export const radius = {
  card: 12,
  button: 8,
  input: 8,
  pill: 20,
  toggle: 6,
  sheet: 16,
}

export const layout = {
  maxContentWidth: 720,
  coverMaxWidth: 380,
}

export const PRIORITY_COLOR: Record<string, string> = {
  high: '#fb7185',
  medium: '#2dd4bf',
  low: '#38bdf8',
}

export const PRIORITY_LABEL: Record<string, string> = {
  high: 'גבוהה',
  medium: 'בינונית',
  low: 'נמוכה',
}

/**
 * Canonical task statuses, mirroring `@ak-system/types`. Duplicated rather than imported so the
 * Metro bundler never has to resolve a workspace package (same precedent as PRIORITY_* above).
 * Keep in sync with packages/types/src/index.ts.
 */
export const STATUS_ORDER = [
  'not_started',
  'pending',
  'in_progress',
  'blocked',
  'done',
  'cancelled',
] as const

export type StatusKey = (typeof STATUS_ORDER)[number]

export const STATUS_COLOR: Record<string, string> = {
  not_started: '#7a89ab',
  pending: '#f472b6',
  in_progress: '#38bdf8',
  blocked: '#f59e0b',
  done: '#2dd4bf',
  cancelled: '#9a7bc4',
}

export const STATUS_LABEL: Record<string, string> = {
  not_started: 'לא התחיל',
  pending: 'בהמתנה',
  in_progress: 'בתהליך',
  blocked: 'חסום',
  done: 'הושלם',
  cancelled: 'בוטל',
}
