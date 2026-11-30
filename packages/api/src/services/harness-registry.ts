/**
 * What the lifecycle needs to know about each insight kind (spec: harness-hardening, sections A and G).
 *
 * Kept free of imports from the reasoner so the lifecycle, the reader and the tests can all use it.
 */

export type InsightTier = 'insight' | 'maintenance'
export type InsightMode = 'live' | 'shadow'
export type ReopenRule = 'new_entity' | 'threshold' | 'cooldown_only'

export interface KindConfig {
  tier: InsightTier
  /** Shadow kinds run the same lifecycle but are never shown, briefed or pushed. */
  mode: InsightMode
  /** Only these kinds are reworded by the model; the rest keep the deterministic template. */
  phrase: boolean
  /** `ttl_only` cards are never retired by absence, only by `expiresAt`. */
  retire: 'on_clear' | 'ttl_only'
  /** Retire after two consecutive clear runs. False for kinds whose key embeds a date or period. */
  hysteresis: boolean
  /** When a card the owner closed may come back. */
  reopenOn: ReopenRule
  /** Minimum days after an owner close before any reopen. */
  cooldownDays: number
  /** Sources that must all be fresh for the detector to say anything. */
  requires: SourceName[]
  /** At least one of these must be fresh. */
  requiresAny: SourceName[]
  /** Used when fresh. A stale one must never be read as silence. */
  optional: SourceName[]
}

/** Same names as `HARNESS_SOURCES` (kept as a literal here so this file stays import-free). */
export type SourceName = 'calendar' | 'gmail' | 'outlook_mail' | 'slack' | 'teams' | 'whatsapp' | 'notion' | 'bank'

const MESSAGING: SourceName[] = ['whatsapp', 'gmail', 'outlook_mail', 'slack', 'teams']

const DEFAULTS: KindConfig = {
  tier: 'insight',
  mode: 'live',
  phrase: false,
  retire: 'on_clear',
  hysteresis: true,
  reopenOn: 'new_entity',
  cooldownDays: 14,
  requires: [],
  requiresAny: [],
  optional: [],
}

const kind = (overrides: Partial<KindConfig>): KindConfig => ({ ...DEFAULTS, ...overrides })

/** Person-relationship cards wait 30 days, queue cards 7, everything else 14 (decided by the owner, 2026-11-30). */
export const KIND_REGISTRY: Record<string, KindConfig> = {
  unpaid_invoice: kind({ tier: 'maintenance' }),
  reply_backlog: kind({ tier: 'maintenance', reopenOn: 'threshold', cooldownDays: 7, optional: ['gmail', 'outlook_mail', 'whatsapp', 'slack'] }),
  // Both produced almost only noise in November (63 of 64 and 44 of 44 expired untouched).
  // They stay in shadow until their rewrite (phase 2) is measured.
  unanswered_thread: kind({ mode: 'shadow', phrase: true, requires: ['calendar'], requiresAny: ['gmail', 'outlook_mail'] }),
  silent_before_meeting: kind({ mode: 'shadow', phrase: true, reopenOn: 'cooldown_only', cooldownDays: 30, requires: ['calendar'], optional: MESSAGING }),
  cooling_with_open_loop: kind({ phrase: true, reopenOn: 'cooldown_only', cooldownDays: 30, requires: ['calendar'], optional: MESSAGING }),
  stale_commitment: kind({ phrase: true }),
  commitment_due_no_task: kind({}),
  meeting_no_followthrough: kind({ reopenOn: 'threshold', cooldownDays: 7, requires: ['calendar'] }),
  proposed_commitment_pile: kind({ tier: 'maintenance', reopenOn: 'threshold', cooldownDays: 7 }),
  priority_neglected: kind({ reopenOn: 'cooldown_only', cooldownDays: 21 }),
  calendar_overload: kind({ tier: 'maintenance', hysteresis: false, requires: ['calendar'] }),
  project_gone_quiet: kind({ tier: 'maintenance' }),
  // Compares against categories that include transfers; shadow until those are settled (open question 1).
  spend_spike_vs_meetings: kind({ tier: 'maintenance', mode: 'shadow', hysteresis: false, requires: ['bank'] }),
  vat_filing_window: kind({ tier: 'maintenance', hysteresis: false }),
  project_world_conflict: kind({ tier: 'maintenance' }),
  notion_world_disagreement: kind({ tier: 'maintenance', requires: ['notion'] }),
  recurring_self_pattern: kind({ cooldownDays: 30 }),
  person_need_resurfaced: kind({ cooldownDays: 30 }),
  score_decline: kind({ cooldownDays: 30 }),
  unclosed_goal_setting: kind({ cooldownDays: 30 }),
  relationship_coaching: kind({ retire: 'ttl_only', hysteresis: false, cooldownDays: 30 }),
  harness_detector_review: kind({ tier: 'maintenance', cooldownDays: 30 }),
  // New insights enter in shadow and go live only through the owner's verdict (spec: harness-new-insights).
  promise_task_stalled: kind({ mode: 'shadow' }),
  chased_on_two_channels: kind({ mode: 'shadow', cooldownDays: 7, optional: ['gmail', 'outlook_mail', 'whatsapp', 'slack'] }),
  quote_going_stale: kind({ tier: 'maintenance', mode: 'shadow' }),
}

/** The harness's own notice that a detector is not earning its place. */
export const DETECTOR_REVIEW_KIND = 'harness_detector_review'

export function kindConfig(kindName: string): KindConfig {
  return KIND_REGISTRY[kindName] ?? DEFAULTS
}

/**
 * Kinds that write one row under a constant key and list only their first few items in `sources`.
 * For rows the owner closed before the lifecycle existed, the full closed set is unknown.
 */
export const CONSTANT_KEY_KINDS = new Set([
  'meeting_no_followthrough',
  'commitment_due_no_task',
  'proposed_commitment_pile',
  'unpaid_invoice',
  'project_gone_quiet',
  'reply_backlog',
  'notion_world_disagreement',
])
