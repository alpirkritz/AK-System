'use client'

import Link from 'next/link'
import { HARNESS_DIAGNOSTICS_LABELS as L, HARNESS_KIND_LABELS, HARNESS_SOURCE_LABELS, HARNESS_SOURCE_STATE_LABELS } from '@ak-system/types'
import { useState } from 'react'
import { trpc } from '@/lib/trpc'

type Mode = 'live' | 'shadow' | 'off'

const STATE_COLOR: Record<string, string> = {
  never_ran: '#7a89ab',
  active: '#2dd4bf',
  clear: '#2dd4bf',
  stale: '#e8c547',
  degraded: '#e8474a',
}

const RUN_COLOR: Record<string, string> = {
  running: '#4d9cf0',
  ok: '#2dd4bf',
  partial: '#e8c547',
  failed: '#e8474a',
  skipped_locked: '#7a89ab',
}

const kindName = (kind: string) => HARNESS_KIND_LABELS[kind] ?? kind

function when(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function duration(start: string, end: string | null): string {
  if (!end) return '—'
  const seconds = Math.max(0, Math.round((new Date(end).getTime() - new Date(start).getTime()) / 1000))
  return seconds < 60 ? `${seconds} שנ׳` : `${Math.round(seconds / 60)} דק׳`
}

function percent(rate: number | null): string {
  return rate == null ? '—' : `${Math.round(rate * 100)}%`
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div className="text-[11px] text-[#5a688c] uppercase tracking-wider mb-2">{children}</div>
}

/** Diagnostics for the cross-domain harness (spec: harness-hardening, section L). */
export default function HarnessDiagnosticsPage() {
  const utils = trpc.useUtils()
  const { data: status } = trpc.harness.status.useQuery()
  const { data: stats = [] } = trpc.harness.detectorStats.useQuery()
  const { data: runs = [] } = trpc.harness.runs.useQuery({ limit: 20 })
  const { data: shadow = [] } = trpc.harness.shadowInsights.useQuery({ days: 14 })
  const { data: mutes = [] } = trpc.harness.mutes.useQuery()
  const { data: sources = [] } = trpc.harness.sources.useQuery()
  const { data: visible } = trpc.harness.visibleMedian.useQuery({ days: 14 })
  // Why the last attempt to switch a kind to live was refused, per kind.
  const [refused, setRefused] = useState<Record<string, string>>({})

  const refresh = () => {
    utils.harness.status.invalidate()
    utils.harness.detectorStats.invalidate()
    utils.harness.runs.invalidate()
    utils.harness.shadowInsights.invalidate()
    utils.harness.mutes.invalidate()
    utils.harness.sources.invalidate()
    utils.harness.visibleMedian.invalidate()
    utils.harness.insights.invalidate()
  }
  const runNow = trpc.harness.runReasoner.useMutation({ onSettled: refresh })
  const setMode = trpc.harness.setDetectorMode.useMutation({
    onSuccess: (result, input) => {
      setRefused((current) => {
        const next = { ...current }
        if (result.ok) delete next[input.kind]
        else next[input.kind] = result.message
        return next
      })
    },
    onSettled: refresh,
  })
  const judge = trpc.harness.judgeShadowInsight.useMutation({ onSettled: refresh })
  const removeMute = trpc.harness.removeMute.useMutation({ onSettled: refresh })

  const state = status?.state ?? 'never_ran'

  return (
    <div className="max-w-4xl mx-auto pb-16" data-testid="harness-diagnostics">
      <div className="mb-6">
        <Link href="/settings" className="text-xs text-[#5a688c] hover:text-[#7a89ab]">
          {L.back}
        </Link>
        <h1 className="text-xl font-bold mt-2">{L.title}</h1>
        <p className="text-xs text-[#5a688c] mt-1">{L.subtitle}</p>
      </div>

      {/* State */}
      <div className="card p-4 mb-6 flex items-center gap-3 flex-wrap" style={{ borderInlineStart: `3px solid ${STATE_COLOR[state]}` }}>
        <span className="text-sm font-semibold" style={{ color: STATE_COLOR[state] }} data-testid="harness-state">
          {L.state[state]}
        </span>
        <span className="text-[12px] text-[#7a89ab]">{when(status?.lastReasonedAt)}</span>
        {status && status.failingDetectors.length > 0 && (
          <span className="text-[12px] text-[#e8474a]">{status.failingDetectors.map(kindName).join(' · ')}</span>
        )}
        <button
          type="button"
          className="btn btn-primary text-[12px] mr-auto"
          disabled={runNow.isPending}
          onClick={() => runNow.mutate({ trigger: 'manual' })}
          data-testid="harness-run-now"
        >
          {runNow.isPending ? L.running : L.runNow}
        </button>
      </div>

      {/* Sources */}
      <div className="mb-6">
        <SectionTitle>{L.sources}</SectionTitle>
        <div className="card p-0 overflow-x-auto">
          <table className="w-full text-[12px]" data-testid="harness-sources">
            <thead>
              <tr className="text-[#5a688c] text-right">
                {Object.values(L.sourceColumns).map((label) => (
                  <th key={label} className="font-normal px-3 py-2 whitespace-nowrap">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sources.map((s) => (
                <tr key={s.source} className="border-t border-[#1e2740] align-top" data-source={s.source} data-state={s.state}>
                  <td className="px-3 py-2 text-[#cdd7ea] whitespace-nowrap">{HARNESS_SOURCE_LABELS[s.source] ?? s.source}</td>
                  <td
                    className="px-3 py-2 whitespace-nowrap"
                    style={{ color: s.state === 'ok' ? '#2dd4bf' : s.state === 'stale' ? '#e8c547' : '#7a89ab' }}
                  >
                    {HARNESS_SOURCE_STATE_LABELS[s.state]}
                  </td>
                  <td className="px-3 py-2 text-[#8593b3] whitespace-nowrap">{when(s.lastOkAt)}</td>
                  <td className="px-3 py-2 text-[#8593b3]">
                    {when(s.lastAttemptAt)}
                    {s.lastError && <div className="text-[#e8474a]">{s.lastError}</div>}
                  </td>
                  <td className="px-3 py-2 text-[#7a89ab]">{s.usedBy.map(kindName).join(' · ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Kinds */}
      <div className="mb-6">
        <SectionTitle>
          {L.kinds} · {L.statsWindow}
        </SectionTitle>
        {visible && visible.median != null && (
          <div className="text-[12px] text-[#8593b3] mb-2" data-testid="harness-visible-median">
            {L.visibleMedian}: <span className="text-[#cdd7ea]">{visible.median}</span>
            {visible.median > visible.limit && <span className="text-[#e8c547]"> · {L.overLimit} ({visible.limit})</span>}
          </div>
        )}
        <div className="card p-0 overflow-x-auto">
          <table className="w-full text-[12px]" data-testid="harness-kinds">
            <thead>
              <tr className="text-[#5a688c] text-right">
                {Object.values(L.kindColumns).map((label) => (
                  <th key={label} className="font-normal px-3 py-2 whitespace-nowrap">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {stats.map((s) => (
                <tr key={s.kind} className="border-t border-[#1e2740]" data-kind={s.kind}>
                  <td className="px-3 py-2 text-[#cdd7ea]">
                    {kindName(s.kind)}
                    {s.suggestShadow && <div className="text-[11px] text-[#e8c547]">{L.suggestShadow}</div>}
                    {s.mode === 'shadow' && (s.shadowCards14d > 0 || s.judged > 0) && (
                      <div className="text-[11px] text-[#7a89ab]" data-testid="harness-shadow-evidence">
                        {s.shadowCards14d} כרטיסים שקטים · {L.shadowEvidence} {s.judged}
                        {s.usefulShare != null && ` · ${Math.round(s.usefulShare * 100)}% ${L.useful}`}
                      </div>
                    )}
                    {s.mode === 'shadow' && (s.promotionBlockedBy || refused[s.kind]) && (
                      <div className="text-[11px] text-[#e8c547]" data-testid="harness-promotion-blocked">
                        {L.blockedLive}: {refused[s.kind] ?? s.promotionBlockedBy}{' '}
                        <button
                          type="button"
                          className="underline text-[#7a89ab] hover:text-[#cdd7ea]"
                          disabled={setMode.isPending}
                          onClick={() => {
                            if (window.confirm(L.overrideConfirm)) setMode.mutate({ kind: s.kind, mode: 'live', override: true })
                          }}
                        >
                          {L.overrideLive}
                        </button>
                      </div>
                    )}
                    {s.blockedBy && (
                      <div className="text-[11px] text-[#e8c547]" dir="ltr">
                        {L.blockedBy} {s.blockedBy}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 text-[#7a89ab] whitespace-nowrap">{L.tier[s.tier]}</td>
                  <td className="px-3 py-2">
                    <select
                      className="input text-[12px] py-1 px-2"
                      value={s.mode}
                      disabled={setMode.isPending}
                      aria-label={`${L.kindColumns.mode}: ${kindName(s.kind)}`}
                      onChange={(e) => setMode.mutate({ kind: s.kind, mode: e.target.value as Mode })}
                    >
                      {(['live', 'shadow', 'off'] as Mode[]).map((mode) => (
                        <option key={mode} value={mode}>
                          {L.mode[mode]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2 text-[#8593b3]">{s.shown}</td>
                  <td className="px-3 py-2 text-[#2dd4bf]">{s.acted}</td>
                  <td className="px-3 py-2 text-[#8593b3]">{s.dismissed}</td>
                  <td className="px-3 py-2 text-[#8593b3]">{s.ignored}</td>
                  <td className="px-3 py-2 text-[#cdd7ea]">{percent(s.usefulRate)}</td>
                  <td className="px-3 py-2 text-[#8593b3]">{s.open}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Runs */}
      <div className="mb-6">
        <SectionTitle>{L.runs}</SectionTitle>
        <div className="card p-0 overflow-x-auto">
          <table className="w-full text-[12px]" data-testid="harness-runs">
            <thead>
              <tr className="text-[#5a688c] text-right">
                {Object.values(L.runColumns).map((label) => (
                  <th key={label} className="font-normal px-3 py-2 whitespace-nowrap">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => {
                const problems = run.detectors.filter((d) => d.status !== 'ok' || d.truncated)
                const c = run.counts
                return (
                  <tr key={run.id} className="border-t border-[#1e2740] align-top">
                    <td className="px-3 py-2 text-[#cdd7ea] whitespace-nowrap">{when(run.startedAt)}</td>
                    <td className="px-3 py-2 text-[#7a89ab]" dir="ltr">
                      {run.trigger}
                    </td>
                    <td className="px-3 py-2 text-[#7a89ab]">{L.lock[run.lock as 'index' | 'reason'] ?? run.lock}</td>
                    <td className="px-3 py-2 whitespace-nowrap" style={{ color: RUN_COLOR[run.status] ?? '#8593b3' }}>
                      {L.runStatus[run.status as keyof typeof L.runStatus] ?? run.status}
                    </td>
                    <td className="px-3 py-2 text-[#8593b3] whitespace-nowrap">{duration(run.startedAt, run.finishedAt)}</td>
                    <td className="px-3 py-2 text-[#8593b3] whitespace-nowrap">
                      {run.lock === 'reason' ? `+${c.created} · ↺${c.reopened} · −${c.retired} · 🔔${c.pushed}` : '—'}
                    </td>
                    <td className="px-3 py-2 text-[#e8c547]">
                      {problems.map((d) => `${kindName(d.name)}${d.truncated ? ' (חלקי)' : ''}${d.status !== 'ok' ? ` (${d.status})` : ''}`).join(' · ')}
                      {run.error && <div className="text-[#e8474a]">{run.error}</div>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Shadow */}
      <div className="mb-6">
        <SectionTitle>{L.shadow}</SectionTitle>
        {shadow.length === 0 ? (
          <div className="card p-3 text-[12px] text-[#5a688c]">{L.shadowEmpty}</div>
        ) : (
          <div className="card p-0" data-testid="harness-shadow">
            {shadow.slice(0, 30).map((card) => (
              <div key={card.id} className="px-3 py-2 border-t border-[#1e2740] first:border-t-0">
                <div className="text-[12px] text-[#cdd7ea]">
                  <span className="text-[#5a688c]">{kindName(card.kind)} · </span>
                  {card.title}
                </div>
                <div className="text-[11px] text-[#7a89ab]">
                  {card.body} · {when(card.lastFiredAt)}
                </div>
                <div className="flex items-center gap-2 mt-1" data-testid="harness-shadow-verdict">
                  {(['useful', 'not_useful'] as const).map((verdict) => (
                    <button
                      key={verdict}
                      type="button"
                      className={`btn text-[11px] py-0.5 px-2 ${card.verdict === verdict ? 'btn-primary' : 'btn-ghost'}`}
                      aria-pressed={card.verdict === verdict}
                      disabled={judge.isPending}
                      onClick={() => judge.mutate({ id: card.id, verdict: card.verdict === verdict ? null : verdict })}
                    >
                      {verdict === 'useful' ? L.useful : L.notUseful}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Mutes */}
      <div>
        <SectionTitle>{L.mutes}</SectionTitle>
        {mutes.length === 0 ? (
          <div className="card p-3 text-[12px] text-[#5a688c]">{L.mutesEmpty}</div>
        ) : (
          <div className="card p-0" data-testid="harness-mutes">
            {mutes.map((mute) => (
              <div key={mute.id} className="px-3 py-2 border-t border-[#1e2740] first:border-t-0 flex items-center gap-3">
                <span className="text-[12px] text-[#cdd7ea]">{mute.label}</span>
                <span className="text-[11px] text-[#7a89ab]">{kindName(mute.kind)}</span>
                <button
                  type="button"
                  className="btn btn-ghost text-[11px] py-1 px-2 mr-auto"
                  disabled={removeMute.isPending}
                  onClick={() => removeMute.mutate({ id: mute.id })}
                >
                  {L.removeMute}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
