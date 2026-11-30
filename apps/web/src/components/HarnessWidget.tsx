'use client'

import { memo, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { HARNESS_CARD_LABELS as L, HARNESS_SNOOZE_OPTIONS, HARNESS_SOURCE_LABELS, HARNESS_STATE_NOTICE } from '@ak-system/types'
import { trpc } from '@/lib/trpc'

type Severity = 'info' | 'attention' | 'urgent'

interface InsightSource {
  nodeId: string
  kind: string
  label: string
}

interface Insight {
  id: string
  kind: string
  title: string
  body: string
  severity: string
  score: number
  personId: string | null
  sources: InsightSource[]
  generatedAt: string
  tier: 'insight' | 'maintenance'
  /** The card was closed before and came back. */
  reopened: boolean
  /** Items that were not on the card when it was last closed. */
  newItemIds: string[]
  /** Commitments the card is about; "טיפלתי" can close them too. */
  commitmentCount: number
  /** Who "never show this again about …" would apply to; null when the card has no single subject. */
  muteLabel: string | null
}

const SEVERITY_COLOR: Record<Severity, string> = {
  urgent: '#e8474a',
  attention: '#e8c547',
  info: '#4d9cf0',
}

const SEVERITY_LABEL: Record<Severity, string> = {
  urgent: 'דחוף',
  attention: 'לשים לב',
  info: 'לידיעה',
}

const SOURCE_KIND_LABEL: Record<string, string> = {
  person: 'איש קשר',
  meeting: 'פגישה',
  commitment: 'התחייבות',
  financial_event: 'פיננסי',
  whatsapp_signal: 'וואטסאפ',
  voice_recording: 'הקלטה',
  email_thread: 'מייל',
  project: 'פרויקט',
  invoice: 'חשבונית',
  vat_period: 'מע״מ',
  calendar_day: 'יום ביומן',
  reply_queue: 'תור תשובות',
  conversation: 'שיחה',
  detector: 'סוג תובנה',
  topic: 'נושא',
}

function agoLabel(iso: string | null | undefined): string | null {
  if (!iso) return null
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000))
  if (!Number.isFinite(mins)) return null
  if (mins < 60) return `עודכן לפני ${mins} דק׳`
  const hours = Math.round(mins / 60)
  return hours < 48 ? `עודכן לפני ${hours} שעות` : `עודכן לפני ${Math.round(hours / 24)} ימים`
}

function severityOf(raw: string): Severity {
  return raw === 'urgent' || raw === 'attention' ? raw : 'info'
}

const SVG_LINK = (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M6.5 9.5a2.5 2.5 0 003.5 0l2-2a2.5 2.5 0 00-3.5-3.5l-.6.6M9.5 6.5a2.5 2.5 0 00-3.5 0l-2 2a2.5 2.5 0 003.5 3.5l.6-.6"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    />
  </svg>
)

/** What the owner can say about a card. Each is a different statement, so each is a different button. */
export type CardAction =
  | { type: 'acted'; closeUnderlying: boolean; closeTasks?: boolean }
  | { type: 'snooze'; days: 1 | 3 | 7 }
  | { type: 'dismiss'; reason: 'not_relevant' | 'wrong'; muteEntity: boolean }

type Panel = 'acted' | 'snooze' | 'not_relevant' | 'wrong' | null

const InsightCard = memo(function InsightCard({
  insight,
  onAction,
  busy,
  downgraded,
  focused,
}: {
  insight: Insight
  onAction: (action: CardAction) => void
  busy: boolean
  downgraded: boolean
  /** The card a push linked to: scrolled into view and outlined for a moment. */
  focused: boolean
}) {
  const [panel, setPanel] = useState<Panel>(null)
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [focused])
  const [closeUnderlying, setCloseUnderlying] = useState(true)
  const [mute, setMute] = useState(false)
  const [closeTasks, setCloseTasks] = useState(false)
  // Only this card is about commitments that already have a task.
  const hasTasks = insight.kind === 'promise_task_stalled'

  const severity = severityOf(insight.severity)
  const projectSource = insight.sources.find((s) => s.kind === 'project')
  const projectId = projectSource?.nodeId.startsWith('project:') ? projectSource.nodeId.slice('project:'.length) : null
  const color = SEVERITY_COLOR[severity]
  const newIds = new Set(insight.newItemIds)

  const open = (next: Exclude<Panel, null>) => {
    setMute(false)
    setCloseTasks(false)
    setCloseUnderlying(true)
    setPanel((current) => (current === next ? null : next))
  }
  // An action with nothing to choose goes through at once; a panel opens only when there is a choice.
  const onActed = () => (insight.commitmentCount > 0 ? open('acted') : onAction({ type: 'acted', closeUnderlying: false }))
  const onDismiss = (reason: 'not_relevant' | 'wrong') =>
    insight.muteLabel ? open(reason) : onAction({ type: 'dismiss', reason, muteEntity: false })

  return (
    <article
      ref={ref}
      className="card p-3 mb-2.5 border-r-2"
      style={{ borderRightColor: color, ...(focused ? { outline: '2px solid #2dd4bf', outlineOffset: 2 } : {}) }}
      aria-label={insight.title}
      data-focused={focused ? 'true' : undefined}
      data-testid="harness-card"
      data-kind={insight.kind}
    >
      <div className="flex items-start gap-2">
        <span
          className="text-[10px] font-bold px-1.5 py-0.5 rounded-full shrink-0 mt-0.5"
          style={{ background: `${color}22`, color }}
        >
          {SEVERITY_LABEL[severity]}
        </span>
        {insight.reopened && (
          <span
            className="text-[10px] px-1.5 py-0.5 rounded-full shrink-0 mt-0.5 text-[#2dd4bf] border border-[#2dd4bf55]"
            data-testid="harness-card-reopened"
          >
            {insight.newItemIds.length > 0 ? L.returned : L.stillOpen}
          </span>
        )}
        {downgraded && (
          <span
            className="text-[10px] px-1.5 py-0.5 rounded-full shrink-0 mt-0.5 text-[#7a89ab] border border-[#29395d]"
            title={L.weakenedHint}
          >
            {L.weakened}
          </span>
        )}
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-medium text-[#cdd7ea]">{insight.title}</h3>
          <p className="text-[12px] text-[#8593b3] mt-1 leading-relaxed">{insight.body}</p>
        </div>
      </div>

      {insight.sources.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap mt-2.5 pt-2 border-t border-[#1e2740]">
          <span className="text-[10px] text-[#4d659c] shrink-0">{L.basedOn}</span>
          {insight.sources.slice(0, 4).map((s) => {
            const isNew = newIds.has(s.nodeId)
            return (
              <span
                key={s.nodeId}
                className="text-[10px] px-1.5 py-0.5 rounded-md"
                style={{
                  background: isNew ? 'rgba(45,212,191,0.12)' : 'rgba(255,255,255,0.04)',
                  color: isNew ? '#2dd4bf' : '#7a89ab',
                }}
                title={isNew ? `${L.newSince}: ${s.label}` : s.label}
              >
                {SOURCE_KIND_LABEL[s.kind] ?? s.kind} · {s.label.slice(0, 24)}
                {isNew && <span className="font-bold"> · חדש</span>}
              </span>
            )
          })}
        </div>
      )}

      <div className="flex items-center gap-2 mt-2.5 flex-wrap">
        {insight.personId && (
          <Link href={`/people?person=${insight.personId}`} className="btn btn-ghost text-[12px] py-1 px-3 no-underline">
            {L.openCard}
          </Link>
        )}
        {projectId && (
          <Link href={`/projects/${projectId}`} className="btn btn-ghost text-[12px] py-1 px-3 no-underline">
            {L.openProject}
          </Link>
        )}
        <button type="button" className="btn btn-ghost text-[12px] py-1 px-3" onClick={onActed} disabled={busy} aria-expanded={panel === 'acted'}>
          {L.acted}
        </button>
        <button type="button" className="btn btn-ghost text-[12px] py-1 px-3" onClick={() => open('snooze')} disabled={busy} aria-expanded={panel === 'snooze'}>
          {L.notNow}
        </button>
        <button type="button" className="btn btn-ghost text-[12px] py-1 px-3" onClick={() => onDismiss('not_relevant')} disabled={busy} aria-expanded={panel === 'not_relevant'}>
          {L.notRelevant}
        </button>
        <button type="button" className="btn btn-ghost text-[12px] py-1 px-3" onClick={() => onDismiss('wrong')} disabled={busy} aria-expanded={panel === 'wrong'}>
          {L.wrong}
        </button>
      </div>

      {panel && (
        <div
          className="flex items-center gap-3 flex-wrap mt-2 pt-2 border-t border-[#1e2740] text-[12px] text-[#8593b3]"
          data-testid="harness-card-panel"
        >
          {panel === 'snooze' &&
            HARNESS_SNOOZE_OPTIONS.map((option) => (
              <button
                key={option.days}
                type="button"
                className="btn btn-secondary text-[12px] py-1 px-3"
                disabled={busy}
                onClick={() => onAction({ type: 'snooze', days: option.days })}
              >
                {option.label}
              </button>
            ))}

          {panel === 'acted' && (
            <>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={closeUnderlying} onChange={(e) => setCloseUnderlying(e.target.checked)} />
                {insight.commitmentCount === 1 ? L.closeCommitment : `${L.closeCommitments} (${insight.commitmentCount})`}
              </label>
              {hasTasks && (
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={closeTasks} onChange={(e) => setCloseTasks(e.target.checked)} />
                  {L.closeTasks}
                </label>
              )}
              <button type="button" className="btn btn-primary text-[12px] py-1 px-3" disabled={busy} onClick={() => onAction({ type: 'acted', closeUnderlying, closeTasks })}>
                {L.confirm}
              </button>
            </>
          )}

          {(panel === 'not_relevant' || panel === 'wrong') && (
            <>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={mute} onChange={(e) => setMute(e.target.checked)} />
                {L.neverAbout} {insight.muteLabel}
              </label>
              <button
                type="button"
                className="btn btn-primary text-[12px] py-1 px-3"
                disabled={busy}
                onClick={() => onAction({ type: 'dismiss', reason: panel, muteEntity: mute })}
              >
                {L.confirm}
              </button>
            </>
          )}

          <button type="button" className="btn btn-ghost text-[12px] py-1 px-3" onClick={() => setPanel(null)} disabled={busy}>
            {L.cancel}
          </button>
        </div>
      )}
    </article>
  )
})

/** The main list shows this many; the rest sit behind "עוד N". */
const VISIBLE_COUNT = 5

/**
 * Cross-domain insights from the harness, in two groups: insights (plus anything urgent), and a
 * collapsed row of upkeep reminders. Hidden when nothing is open and the harness is healthy.
 * When nothing is open because the harness is stale or some checks fail, it says so in one line:
 * an empty dashboard must mean "checked, clear", never "broken".
 */
export function HarnessWidget() {
  const [expanded, setExpanded] = useState(false)
  const [maintenanceOpen, setMaintenanceOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  const { data: insights = [], isLoading, refetch } = trpc.harness.insights.useQuery({ limit: 30 })
  // A push links to its card: /?insight=<id>.
  const focusId = useSearchParams()?.get('insight') ?? null
  const focusInList = !!focusId && (insights as Insight[]).some((i) => i.id === focusId)
  const { data: focusState } = trpc.harness.insightState.useQuery({ id: focusId ?? '' }, { enabled: !!focusId && !isLoading && !focusInList })
  const focusClosed = !!focusId && !focusInList && !!focusState?.status && focusState.status !== 'open'
  const [focusActive, setFocusActive] = useState(true)
  useEffect(() => {
    if (!focusInList) return
    const timer = setTimeout(() => setFocusActive(false), 6000)
    return () => clearTimeout(timer)
  }, [focusInList])
  const { data: world } = trpc.harness.worldState.useQuery({ insightLimit: 1 })
  const downgradedKinds = new Set(
    ((world?.kindStats ?? []) as Array<{ kind: string; downgraded: boolean }>).filter((k) => k.downgraded).map((k) => k.kind),
  )
  const freshness = agoLabel(world?.reasonedAt as string | null | undefined)

  const settle = {
    onSuccess: () => {
      refetch()
      setBusyId(null)
    },
    onError: () => setBusyId(null),
  }
  const acted = trpc.harness.markActed.useMutation(settle)
  const dismiss = trpc.harness.dismissInsight.useMutation(settle)
  const snooze = trpc.harness.snoozeInsight.useMutation(settle)

  const run = (id: string, action: CardAction) => {
    setBusyId(id)
    if (action.type === 'acted') acted.mutate({ id, closeUnderlying: action.closeUnderlying, closeTasks: action.closeTasks ?? false })
    else if (action.type === 'snooze') snooze.mutate({ id, days: action.days })
    else dismiss.mutate({ id, reason: action.reason, muteEntity: action.muteEntity })
  }

  const staleSources = ((world?.staleSources ?? []) as Array<{ source: string }>).map((s) => HARNESS_SOURCE_LABELS[s.source] ?? s.source)
  const closedNotice = focusClosed ? (
    <div className="card px-3 py-2 mb-2.5 text-[12px] text-[#8593b3]" role="status" data-testid="harness-focus-closed">
      {L.alreadyClosed}
    </div>
  ) : null

  if (isLoading) return null
  if (insights.length === 0) {
    const state = world?.state
    if (state !== 'stale' && state !== 'degraded') return closedNotice
    return (
      <section aria-label={L.insights} data-testid="harness-health-notice">
        <div
          className="card px-4 py-3 flex items-center gap-3 text-[13px]"
          style={{ borderInlineStart: '3px solid #e8c547' }}
          role="status"
        >
          <span className="text-[#e8c547]">{SVG_LINK}</span>
          <span className="text-[#c5d0e6]">
            {HARNESS_STATE_NOTICE[state]}
            {staleSources.length > 0 && ` ${L.staleSources}: ${staleSources.join(', ')}.`}
          </span>
          {freshness && <span className="text-[11px] text-[#5a688c]">{freshness}</span>}
          <Link href="/settings/harness" className="text-[11px] text-[#2dd4bf] hover:underline mr-auto">
            אבחון
          </Link>
        </div>
      </section>
    )
  }

  const list = insights as Insight[]
  // Upkeep is kept apart, but never hidden when it is urgent.
  const main = list.filter((i) => i.tier !== 'maintenance' || i.severity === 'urgent')
  const maintenance = list.filter((i) => i.tier === 'maintenance' && i.severity !== 'urgent')
  // A linked card must be on screen even when it sits behind "עוד N" or in the maintenance row.
  const focusIndex = focusId ? main.findIndex((i) => i.id === focusId) : -1
  const showAll = expanded || focusIndex >= VISIBLE_COUNT
  const visible = showAll ? main : main.slice(0, VISIBLE_COUNT)
  const maintenanceShown = maintenanceOpen || (!!focusId && maintenance.some((i) => i.id === focusId))
  const urgentCount = list.filter((i) => i.severity === 'urgent').length
  const card = (insight: Insight) => (
    <InsightCard
      key={insight.id}
      insight={insight}
      busy={busyId === insight.id}
      downgraded={downgradedKinds.has(insight.kind)}
      focused={focusActive && insight.id === focusId}
      onAction={(action) => run(insight.id, action)}
    />
  )

  return (
    <section aria-label={L.insights} data-testid="harness-widget">
      <div className="flex items-center gap-3 mb-3">
        <span className="text-[#4d9cf0]">{SVG_LINK}</span>
        <h2 className="text-base font-semibold text-[#eef3fb]">{L.insights}</h2>
        {freshness && <span className="text-[11px] text-[#5a688c]">{freshness}</span>}
        {urgentCount > 0 && (
          <span
            className="text-[11px] font-bold px-2 py-0.5 rounded-full"
            style={{ background: 'rgba(232,71,74,0.2)', color: '#e8474a' }}
          >
            {urgentCount}
          </span>
        )}
        <div className="flex-1" />
        {main.length > VISIBLE_COUNT && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="text-xs text-[#647399] hover:text-[#8593b3] transition-colors py-1 px-2 rounded"
            aria-expanded={showAll}
          >
            {showAll ? L.collapse : `${L.more} ${main.length - VISIBLE_COUNT}`}
          </button>
        )}
      </div>

      {closedNotice}
      {visible.map(card)}

      {maintenance.length > 0 && (
        <div className="mt-1">
          <button
            type="button"
            onClick={() => setMaintenanceOpen((v) => !v)}
            className="w-full card px-3 py-2 flex items-center gap-2 text-[12px] text-[#8593b3] hover:text-[#cdd7ea] transition-colors"
            aria-expanded={maintenanceShown}
            data-testid="harness-maintenance-toggle"
          >
            <span className="font-semibold">{L.maintenance}</span>
            <span className="text-[11px] px-1.5 py-0.5 rounded-full" style={{ background: 'rgba(255,255,255,0.06)' }}>
              {maintenance.length}
            </span>
            {!maintenanceShown && (
              <span className="truncate text-[#5a688c]">{maintenance.map((m) => m.title).join(' · ')}</span>
            )}
            <span className="mr-auto text-[#5a688c]">{maintenanceShown ? '▴' : '▾'}</span>
          </button>
          {maintenanceShown && <div className="mt-2.5">{maintenance.map(card)}</div>}
        </div>
      )}
    </section>
  )
}
