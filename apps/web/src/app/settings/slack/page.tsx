'use client'

import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { trpc } from '@/lib/trpc'
import { SlackPeoplePanel } from './SlackPeoplePanel'
import { SlackCronPanel } from '@/components/slack/SlackCronPanel'

const NO_CHANNELS: never[] = []

type Tab = 'connection' | 'channels' | 'insights' | 'people' | 'schedule'
type InsightWindow = 'today' | 'yesterday' | '24h' | '7d' | '30d'
type InsightMode = 'summary' | 'topics' | 'style'

function Toggle({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-[22px] w-10 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
      style={{
        background: checked ? '#4A154B' : '#2f4368',
        border: `1px solid ${checked ? '#7c3aed66' : '#3a507d'}`,
      }}
    >
      <span
        className="absolute top-[3px] h-4 w-4 rounded-full bg-white transition-transform shadow"
        style={{ transform: `translateX(${checked ? '19px' : '3px'})` }}
      />
    </button>
  )
}

interface ChannelDraft {
  channelId: string
  name: string
  isPrivate: boolean | number
  enabled: boolean | number
  fomoEnabled: boolean | number
  fomoThreshold: number
  fomoWindowMinutes: number
  keywords: string
  kind?: string
  priority?: number
  projectId?: string | null
  projectName?: string | null
  messagesLast7d?: number
  lastActivityAt?: number | null
  expanded?: boolean
}

const PRIORITY_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: 'רגיל' },
  { value: 1, label: 'חשוב' },
  { value: 2, label: 'קריטי' },
]

function relativeTime(ms: number): string {
  const min = Math.round((Date.now() - ms) / 60_000)
  if (min < 1) return 'עכשיו'
  if (min < 60) return `לפני ${min} דק׳`
  const h = Math.round(min / 60)
  if (h < 48) return `לפני ${h} שע׳`
  return `לפני ${Math.round(h / 24)} ימים`
}

const KIND_SECTIONS: { kind: string; label: string }[] = [
  { kind: 'dm', label: 'הודעות פרטיות' },
  { kind: 'group_dm', label: 'קבוצות פרטיות' },
  { kind: 'channel', label: 'ערוצים' },
]

export default function SlackSettingsPage() {
  const searchParams = useSearchParams()
  const [tab, setTab] = useState<Tab>('connection')
  const [message, setMessage] = useState<string | null>(null)
  const [channels, setChannels] = useState<ChannelDraft[]>([])
  const [saving, setSaving] = useState<string | null>(null)
  const [insightChannel, setInsightChannel] = useState('')
  const [insightWindow, setInsightWindow] = useState<InsightWindow>('7d')
  const [insight, setInsight] = useState<{ text: string; messageCount: number } | null>(null)

  const utils = trpc.useUtils()
  const { data: connection, isLoading: connLoading, refetch: refetchConn } = trpc.slack.getConnection.useQuery()
  // The desktop-cache bridge (local-chat-cache-ingest) has no OAuth connection row.
  const { data: cache } = trpc.slack.cacheStatus.useQuery()
  // The EC2 web-session sync (slack-ec2-sync-whatsapp-parity) — the primary source.
  const { data: sync, refetch: refetchSync } = trpc.slack.syncStatus.useQuery()
  const viaCache = !connection?.connected && !!cache?.active
  const hasSlack = !!connection?.connected || viaCache || !!sync?.connected
  const { data: channelData, isLoading: channelsLoading } = trpc.slack.listChannels.useQuery(undefined, {
    enabled: (tab === 'channels' || tab === 'insights') && hasSlack,
  })
  const { data: projectList } = trpc.projects.list.useQuery(undefined, {
    enabled: tab === 'channels' && hasSlack,
  })
  const { data: suggestionRows } = trpc.slack.suggestChannelProjects.useQuery(undefined, {
    enabled: tab === 'channels' && hasSlack,
  })
  const suggestionByChannel = new Map((suggestionRows ?? []).map((sug) => [sug.channelId, sug]))
  // Stable fallback: an inline `= []` default is a new array every render, and the
  // seeding effect below keyed on it re-ran forever ("Maximum update depth exceeded").
  const channelRows = channelData ?? NO_CHANNELS

  const disconnectMut = trpc.slack.disconnect.useMutation({
    onSuccess: async () => {
      setMessage('הסלאק נותק.')
      await utils.slack.getConnection.invalidate()
      refetchConn()
    },
    onError: () => setMessage('לא הצלחתי לנתק. נסה שוב.'),
  })

  const updateChannelMut = trpc.slack.updateChannel.useMutation({
    onSuccess: async () => {
      await Promise.all([utils.slack.listChannels.invalidate(), utils.slack.suggestChannelProjects.invalidate()])
    },
    onError: () => setMessage('לא הצלחתי לשמור. נסה שוב.'),
  })

  const dismissSuggestionMut = trpc.slack.dismissChannelProjectSuggestion.useMutation({
    onSuccess: async () => {
      await utils.slack.suggestChannelProjects.invalidate()
    },
    onError: () => setMessage('לא הצלחתי לשמור. נסה שוב.'),
  })

  const syncNowMut = trpc.slack.syncNow.useMutation({
    onSuccess: async (res) => {
      setMessage(`סונכרן: ${res.stored} הודעות חדשות, ${res.newConversations} שיחות חדשות${res.capped ? ' · ממשיך בסבב הבא' : ''}.`)
      await Promise.all([refetchSync(), utils.slack.listChannels.invalidate(), utils.slack.listMembers.invalidate()])
    },
    onError: (e) => setMessage(`הסנכרון נכשל: ${e.message}`),
  })

  const insightMut = trpc.slack.insights.forGroup.useMutation({
    onSuccess: (res) => setInsight({ text: res.text, messageCount: res.messageCount }),
    onError: (e) => setMessage(`שגיאה: ${e.message}`),
  })

  const syncUsersMut = trpc.slack.syncUsers.useMutation({
    onSuccess: (res) => setMessage(`${res.synced} אנשי קשר עודכנו מסלאק.`),
    onError: () => setMessage('שגיאה בסנכרון משתמשים.'),
  })

  const syncChannelsMut = trpc.slack.syncChannels.useMutation({
    onSuccess: async () => {
      setMessage('ערוצים עודכנו.')
      await utils.slack.listChannels.invalidate()
    },
    onError: () => setMessage('שגיאה בסנכרון ערוצים.'),
  })

  // Seed channel drafts from server data
  useEffect(() => {
    setChannels(
      channelRows.map((ch) => ({
        ...ch,
        keywords: Array.isArray(JSON.parse(ch.keywords || '[]'))
          ? (JSON.parse(ch.keywords || '[]') as string[]).join(', ')
          : '',
        expanded: false,
      })),
    )
  }, [channelRows])

  // Handle URL params from OAuth redirect
  useEffect(() => {
    if (searchParams.get('connected')) {
      setMessage('סלאק חובר בהצלחה!')
      setTab('channels')
    } else if (searchParams.get('error')) {
      setMessage(`שגיאה בחיבור: ${searchParams.get('error')}`)
    }
  }, [searchParams])

  function setChannelField(channelId: string, field: keyof ChannelDraft, value: unknown) {
    setChannels((prev) => prev.map((ch) => (ch.channelId === channelId ? { ...ch, [field]: value } : ch)))
  }

  async function saveChannel(ch: ChannelDraft) {
    setSaving(ch.channelId)
    try {
      const kws = ch.keywords
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean)
      await updateChannelMut.mutateAsync({
        channelId: ch.channelId,
        enabled: !!ch.enabled,
        fomoEnabled: !!ch.fomoEnabled,
        fomoThreshold: ch.fomoThreshold,
        fomoWindowMinutes: ch.fomoWindowMinutes,
        keywords: kws,
        priority: ch.priority ?? 0,
      })
    } finally {
      setSaving(null)
    }
  }

  const TABS: { id: Tab; label: string }[] = [
    { id: 'connection', label: 'חיבור' },
    { id: 'channels', label: 'שיחות' },
    { id: 'insights', label: 'תובנות' },
    { id: 'people', label: 'אנשים מסלאק' },
    { id: 'schedule', label: 'סריקה אוטומטית' },
  ]

  return (
    <div className="max-w-2xl mx-auto px-4 py-8" dir="rtl">
      <h1 className="text-2xl font-bold tracking-tight mb-1">Slack</h1>
      <p className="text-[#888] text-sm mb-6">קריאה בלבד — התחייבויות, FOMO ו-Harness מערוצים נבחרים</p>

      {/* Tabs */}
      <div className="flex gap-1 mb-6 border-b border-[#222]">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-sm font-medium transition-colors ${
              tab === t.id
                ? 'text-[#f0ede6] border-b-2 border-[#e8c547] -mb-px'
                : 'text-[#888] hover:text-[#f0ede6]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Status message */}
      {message && (
        <div className="card mb-4 p-3 text-sm text-[#f0ede6] flex items-center justify-between gap-2">
          <span>{message}</span>
          <button onClick={() => setMessage(null)} className="text-[#888] hover:text-[#f0ede6] text-xs">✕</button>
        </div>
      )}

      {/* ── Connection tab ─────────────────────────────────────────── */}
      {tab === 'connection' && (
        <div className="space-y-4">
          <div className="card p-4 space-y-2" data-testid="slack-ec2-sync-status">
            <div className="flex items-center gap-2">
              <span
                className={`text-lg ${sync?.connected ? (sync.lastResult?.error ? 'text-amber-400' : 'text-green-400') : 'text-[#888]'}`}
                aria-hidden
              >
                ●
              </span>
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-[#f0ede6]">
                  {sync?.connected ? 'מחובר דרך השרת (הסשן שלך, בלי API)' : 'הסשן בשרת לא מחובר'}
                </p>
                <p className="text-xs text-[#888]" data-testid="slack-ec2-sync-last">
                  {sync?.lastRunAt ? `סנכרון אחרון ${relativeTime(new Date(sync.lastRunAt).getTime())}` : 'עוד לא היה סנכרון'}
                  {sync?.lastResult && !sync.lastResult.error && sync.lastResult.conversations != null
                    ? ` · ${sync.lastResult.conversations} שיחות · ${sync.lastResult.stored ?? 0} הודעות חדשות`
                    : ''}
                </p>
              </div>
              <button
                className="btn btn-ghost text-sm"
                onClick={() => syncNowMut.mutate()}
                disabled={!sync?.connected || syncNowMut.isPending}
              >
                {syncNowMut.isPending ? 'מסנכרן...' : 'סנכרן עכשיו'}
              </button>
            </div>
            {sync?.lastResult?.error && (
              <p className="text-xs text-amber-400" data-testid="slack-ec2-sync-error">הסנכרון האחרון נכשל: {sync.lastResult.error}</p>
            )}
            {!sync?.connected && sync?.connectorStatus === 'needs_login' && (
              <p className="text-xs text-amber-400">הסשן פג. צריך להתחבר מחדש מהמק (התחברות SSO חד-פעמית).</p>
            )}
            <p className="text-xs text-[#555]">
              השרת קורא כל 15 דקות את כל ההודעות הפרטיות, הקבוצות והערוצים שבמעקב, דרך הסשן של סלאק שנשמר אצלו. גם כשהמחשב כבוי.
            </p>
          </div>
          {connLoading ? (
            <p className="text-[#888] text-sm">טוען...</p>
          ) : viaCache ? (
            <div className="card p-4 space-y-2" data-testid="slack-cache-status">
              <div className="flex items-center gap-2">
                <span className={`text-lg ${cache?.stale ? 'text-amber-400' : 'text-green-400'}`}>●</span>
                <div>
                  <p className="font-semibold text-[#f0ede6]">גיבוי: אפליקציית Slack במחשב</p>
                  <p className="text-xs text-[#888]" data-testid="slack-cache-heartbeat">
                    {cache?.lastIngestAt
                      ? `הגשר דיווח לאחרונה ${new Date(cache.lastIngestAt).toLocaleString('he-IL')}`
                      : 'הגשר עוד לא דיווח'}
                    {' · '}
                    {cache?.messagesLast24h ?? 0} הודעות ב-24 שעות האחרונות
                    {cache?.lastMessageTs ? ` · הודעה אחרונה ${new Date(cache.lastMessageTs).toLocaleString('he-IL')}` : ''}
                  </p>
                </div>
              </div>
              {cache?.stale && (
                <p className="text-xs text-amber-400" data-testid="slack-cache-stale">
                  הסנכרון לא רץ יותר משעה. בדוק שהמחשב דלוק ושה-job של הגשר (launchd) פעיל.
                </p>
              )}
              <p className="text-xs text-[#555]">
                job במק קורא את הקאש המקומי של אפליקציית סלאק כל 15 דקות ושולח הודעות חדשות לשרת. אין קריאה ל-API של סלאק. גם כשאין הודעות חדשות הוא מדווח, ולכן אפשר לדעת שהוא חי.
              </p>
            </div>
          ) : connection?.connected ? (
            <div className="card p-4 space-y-3">
              <div className="flex items-center gap-2">
                <span className="text-green-400 text-lg">●</span>
                <div>
                  <p className="font-semibold text-[#f0ede6]">{connection.teamName}</p>
                  <p className="text-xs text-[#888]">Workspace מחובר · קריאה בלבד</p>
                </div>
              </div>
              <div className="flex gap-2 pt-1">
                <button
                  className="btn btn-ghost text-sm"
                  onClick={() => syncUsersMut.mutate()}
                  disabled={syncUsersMut.isPending}
                >
                  סנכרן אנשי קשר
                </button>
                <button
                  className="btn btn-danger text-sm"
                  onClick={() => {
                    if (confirm('לנתק את סלאק?')) disconnectMut.mutate()
                  }}
                  disabled={disconnectMut.isPending}
                >
                  התנתק
                </button>
              </div>
              <p className="text-xs text-[#555]">
                Scopes: {connection.scopes}
              </p>
            </div>
          ) : (
            <div className="card p-6 text-center space-y-4">
              <p className="text-[#888] text-sm">
                חבר את סלאק הארגוני כדי לראות התחייבויות, FOMO ו-Harness מהערוצים שתבחר.
              </p>
              <p className="text-xs text-[#555]">
                האפליקציה תדרוש אישור Admin אם ה-Workspace מחייב אישור לאפליקציות.
              </p>
              <a
                href="/api/slack/oauth"
                className="btn btn-primary inline-block text-sm px-6 py-2"
              >
                התחבר ל-Slack
              </a>
            </div>
          )}

          <div className="card p-4 text-xs text-[#555] space-y-1">
            <p className="font-medium text-[#888] mb-2">איך זה עובד</p>
            <p>המערכת קוראת הודעות מהערוצים שתאשר. לא שולחת כלום.</p>
            <p>הרשאות: channels:read, channels:history, groups:history, users:read</p>
            <p>תיעוד: <code className="text-[#888]">/docs/slack-app-request.md</code></p>
          </div>
        </div>
      )}

      {/* ── Channels tab ─────────────────────────────────────────────── */}
      {tab === 'channels' && (
        <div className="space-y-3">
          {!hasSlack ? (
            <p className="text-[#888] text-sm">חבר את סלאק קודם (לשונית חיבור).</p>
          ) : channelsLoading ? (
            <p className="text-[#888] text-sm">טוען ערוצים...</p>
          ) : (
            <>
              <div className="flex items-center justify-between mb-2">
                <p className="text-xs text-[#555]">{channels.length} שיחות · הכול במעקב כברירת מחדל, חוץ מערוצים כלליים (general, announcements…)</p>
                {connection?.connected && (
                  <button
                    className="btn btn-ghost text-xs"
                    onClick={() => syncChannelsMut.mutate()}
                    disabled={syncChannelsMut.isPending}
                  >
                    רענן רשימה
                  </button>
                )}
              </div>

              {channels.length === 0 && (
                <p className="text-[#888] text-sm">
                  לא נמצאו ערוצים. הזמן את האפליקציה לערוץ ב-Slack ולחץ &quot;רענן רשימה&quot;.
                </p>
              )}

              {KIND_SECTIONS.map((section) => {
                const rows = channels.filter((ch) => (ch.kind ?? 'channel') === section.kind)
                if (rows.length === 0) return null
                return (
                <div key={section.kind} className="space-y-2">
                <p className="text-xs font-semibold text-[#888] pt-2">{section.label} ({rows.length})</p>
              {rows.map((ch) => (
                <div key={ch.channelId} className="card">
                  {/* Channel header row */}
                  <div className="flex items-center gap-3 p-3">
                    <Toggle
                      checked={!!ch.enabled}
                      onChange={(v) => {
                        setChannelField(ch.channelId, 'enabled', v)
                        updateChannelMut.mutate({ channelId: ch.channelId, enabled: v })
                      }}
                    />
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-[#f0ede6] truncate">
                        {ch.kind === 'dm' ? '💬' : ch.kind === 'group_dm' ? '👥' : ch.isPrivate ? '🔒' : '#'} {ch.name}
                        {(ch.priority ?? 0) > 0 && (
                          <span className="pill text-[10px] py-0 ms-2">{PRIORITY_OPTIONS.find((p) => p.value === ch.priority)?.label}</span>
                        )}
                      </p>
                      <p className="text-xs text-[#888]" data-testid="slack-channel-activity">
                        {ch.messagesLast7d ? `${ch.messagesLast7d} הודעות ב-7 ימים` : 'אין הודעות ב-7 ימים'}
                        {ch.lastActivityAt ? ` · פעילות אחרונה ${relativeTime(ch.lastActivityAt)}` : ''}
                      </p>
                      {ch.kind === 'channel' && ch.projectId && (
                        <p className="text-xs text-[#2dd4bf] mt-0.5" data-testid="slack-channel-project">
                          פרויקט: {ch.projectName ?? ch.projectId}
                        </p>
                      )}
                      {ch.kind === 'channel' && !ch.projectId && suggestionByChannel.get(ch.channelId) && (
                        <div className="flex items-center gap-2 flex-wrap mt-1" data-testid="slack-channel-suggestion">
                          <span className="text-xs text-[#888]">
                            נראה שזה הערוץ של {suggestionByChannel.get(ch.channelId)!.projectName}
                          </span>
                          <button
                            className="btn btn-primary text-xs !py-0.5 !min-h-0"
                            onClick={() => {
                              const sug = suggestionByChannel.get(ch.channelId)!
                              setChannelField(ch.channelId, 'projectId', sug.projectId)
                              updateChannelMut.mutate({ channelId: ch.channelId, projectId: sug.projectId })
                            }}
                          >
                            אשר
                          </button>
                          <button
                            className="btn btn-ghost text-xs !py-0.5 !min-h-0"
                            onClick={() =>
                              dismissSuggestionMut.mutate({
                                channelId: ch.channelId,
                                projectId: suggestionByChannel.get(ch.channelId)!.projectId,
                              })
                            }
                          >
                            לא
                          </button>
                        </div>
                      )}
                    </div>
                    <button
                      className="text-[#888] hover:text-[#f0ede6] text-xs px-2"
                      onClick={() => setChannelField(ch.channelId, 'expanded', !ch.expanded)}
                    >
                      {ch.expanded ? '▲ סגור' : '▼ הגדרות'}
                    </button>
                  </div>

                  {/* Expanded settings */}
                  {ch.expanded && (
                    <div className="border-t border-[#1a1a1a] p-3 space-y-3">
                      {/* Project — what is written here feeds that project's meeting prep */}
                      {ch.kind === 'channel' && (
                        <label className="flex items-center gap-3 text-sm text-[#f0ede6]">
                          <span className="whitespace-nowrap">פרויקט</span>
                          <select
                            aria-label="פרויקט של הערוץ"
                            data-testid="slack-channel-project-select"
                            className="input text-xs flex-1 min-w-0"
                            value={ch.projectId ?? ''}
                            onChange={(e) => {
                              const projectId = e.target.value || null
                              setChannelField(ch.channelId, 'projectId', projectId)
                              updateChannelMut.mutate({ channelId: ch.channelId, projectId })
                            }}
                          >
                            <option value="">ללא פרויקט</option>
                            {(projectList ?? []).map((pr) => (
                              <option key={pr.id} value={pr.id}>{pr.name}</option>
                            ))}
                          </select>
                        </label>
                      )}
                      {/* Priority — orders the Slack daily digest */}
                      <label className="flex items-center gap-3 text-sm text-[#f0ede6]">
                        <span className="whitespace-nowrap">עדיפות בסיכום</span>
                        <select
                          className="input text-xs !w-28 flex-none"
                          value={ch.priority ?? 0}
                          onChange={(e) => setChannelField(ch.channelId, 'priority', Number(e.target.value))}
                        >
                          {PRIORITY_OPTIONS.map((p) => (
                            <option key={p.value} value={p.value}>{p.label}</option>
                          ))}
                        </select>
                      </label>
                      {/* FOMO */}
                      <div className="flex items-center gap-3">
                        <Toggle
                          checked={!!ch.fomoEnabled}
                          onChange={(v) => setChannelField(ch.channelId, 'fomoEnabled', v)}
                        />
                        <span className="text-sm text-[#f0ede6]">FOMO</span>
                      </div>
                      {!!ch.fomoEnabled && (
                        <div className="flex items-center gap-3 pr-4 flex-wrap">
                          <label className="text-xs text-[#888]">
                            סף הודעות
                            <input
                              type="number"
                              min={2}
                              max={500}
                              value={ch.fomoThreshold}
                              onChange={(e) => setChannelField(ch.channelId, 'fomoThreshold', Number(e.target.value))}
                              className="input text-xs w-16 mr-2"
                            />
                          </label>
                          <label className="text-xs text-[#888]">
                            בדקות
                            <input
                              type="number"
                              min={1}
                              max={60}
                              value={ch.fomoWindowMinutes}
                              onChange={(e) => setChannelField(ch.channelId, 'fomoWindowMinutes', Number(e.target.value))}
                              className="input text-xs w-14 mr-2"
                            />
                          </label>
                        </div>
                      )}
                      {/* Keywords */}
                      <label className="block text-xs text-[#888]">
                        מילות מפתח (מופרדות בפסיק)
                        <input
                          type="text"
                          value={ch.keywords}
                          onChange={(e) => setChannelField(ch.channelId, 'keywords', e.target.value)}
                          placeholder="urgent, דחוף, ..."
                          className="input text-sm mt-1 w-full"
                        />
                      </label>
                      {/* Save */}
                      <div className="flex justify-end">
                        <button
                          className="btn btn-primary text-sm"
                          onClick={() => saveChannel(ch)}
                          disabled={saving === ch.channelId}
                        >
                          {saving === ch.channelId ? 'שומר...' : 'שמור'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
                </div>
                )
              })}
            </>
          )}
        </div>
      )}

      {/* ── Insights tab (like WhatsApp group insights) ────────────────── */}
      {tab === 'insights' && (
        <div className="card p-4 space-y-3" data-testid="slack-insights">
          <p className="text-sm text-[#f0ede6]">תובנות על שיחה</p>
          <p className="text-xs text-[#888]">סיכום, על מה מדברים, או תובנות מעמיקות על ערוץ, קבוצה או צ׳אט פרטי שבמעקב.</p>
          <div className="flex gap-2 flex-wrap">
            <select
              aria-label="שיחה לתובנות"
              className="input text-xs flex-1 min-w-[160px]"
              value={insightChannel}
              onChange={(e) => {
                setInsightChannel(e.target.value)
                setInsight(null)
              }}
            >
              <option value="">בחר שיחה…</option>
              {KIND_SECTIONS.map((section) => {
                const rows = channelRows.filter((c) => !!c.enabled && (c.kind ?? 'channel') === section.kind)
                if (rows.length === 0) return null
                return (
                  <optgroup key={section.kind} label={section.label}>
                    {rows.map((c) => (
                      <option key={c.channelId} value={c.channelId}>
                        {(c.kind ?? 'channel') === 'channel' ? `#${c.name}` : c.name}
                        {c.messagesLast7d ? ` · ${c.messagesLast7d}` : ''}
                      </option>
                    ))}
                  </optgroup>
                )
              })}
            </select>
            <select
              aria-label="טווח זמן לתובנות"
              className="input text-xs !w-28 flex-none"
              value={insightWindow}
              onChange={(e) => {
                setInsightWindow(e.target.value as InsightWindow)
                setInsight(null)
              }}
            >
              <option value="today">היום</option>
              <option value="yesterday">אתמול</option>
              <option value="24h">24 שעות</option>
              <option value="7d">7 ימים</option>
              <option value="30d">30 יום</option>
            </select>
          </div>
          <div className="flex gap-2 flex-wrap">
            {(['summary', 'topics', 'style'] as InsightMode[]).map((mode) => (
              <button
                key={mode}
                className="btn btn-ghost text-xs"
                disabled={insightMut.isPending || !insightChannel}
                onClick={() => {
                  setInsight(null)
                  insightMut.mutate({ channelId: insightChannel, window: insightWindow, mode })
                }}
              >
                {mode === 'summary' ? 'סיכום' : mode === 'topics' ? 'על מה מדברים' : 'תובנות'}
              </button>
            ))}
          </div>
          {insightMut.isPending ? (
            <p className="text-xs text-[#888]">מנתח את השיחה…</p>
          ) : insight ? (
            <div className="border-t border-[#1a1a1a] pt-3 space-y-2" data-testid="slack-insight-result">
              <p className="text-xs text-[#888]">{insight.messageCount} הודעות בטווח שנבחר</p>
              <p className="text-sm text-[#f0ede6] whitespace-pre-wrap leading-relaxed">{insight.text}</p>
            </div>
          ) : null}
        </div>
      )}

      {/* ── People tab ───────────────────────────────────────────────── */}
      {tab === 'people' && <SlackPeoplePanel />}

      {/* ── Schedule tab ─────────────────────────────────────────────── */}
      {tab === 'schedule' && <SlackCronPanel />}
    </div>
  )
}
