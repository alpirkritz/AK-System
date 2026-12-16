'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { CalendarClock, Repeat, Search, User, X } from 'lucide-react'
import { trpc } from '@/lib/trpc'

type Kind = 'series' | 'person'
type Option = { kind: Kind; id: string; name: string; subtitle: string; sortKey: string }
type Filter = 'all' | 'series' | 'person'

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'הכל' },
  { id: 'series', label: 'פגישות חוזרות' },
  { id: 'person', label: 'אנשים' },
]

const CADENCE_HE: Record<string, string> = { weekly: 'שבועית', biweekly: 'דו-שבועית', monthly: 'חודשית', daily: 'יומית' }

function shortDate(iso: string): string {
  return new Date(iso + 'T00:00:00').toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' })
}

/**
 * Global "לדבר על" capture, opened from the small button next to the + (new task).
 * A topic line plus one search box that finds people and recurring meetings together;
 * the topic then waits for the next matching meeting.
 */
export function TopicQuickAddModal({
  open,
  onClose,
  onMessage,
}: {
  open: boolean
  onClose: () => void
  onMessage: (message: string) => void
}) {
  const utils = trpc.useUtils()
  const enabled = { enabled: open, staleTime: 30_000 }
  const { data: people = [], isLoading: peopleLoading } = trpc.people.list.useQuery(undefined, enabled)
  const { data: series = [], isLoading: seriesLoading } = trpc.meetings.listSeries.useQuery(undefined, enabled)

  const [body, setBody] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [picked, setPicked] = useState<Option | null>(null)
  const [active, setActive] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const bodyRef = useRef<HTMLInputElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const create = trpc.meetingTopics.create.useMutation({
    onSuccess: (topic) => {
      void utils.meetingTopics.invalidate()
      onMessage(`נוסף נושא ל${topic.anchor.label}`)
      onClose()
    },
    onError: (e) => setError(e.message),
  })

  // Fresh form each time it opens.
  useEffect(() => {
    if (!open) return
    setBody('')
    setQuery('')
    setFilter('all')
    setPicked(null)
    setActive(0)
    setError(null)
    const t = setTimeout(() => bodyRef.current?.focus(), 30)
    return () => clearTimeout(t)
  }, [open])

  // Recurring meetings first, soonest next occurrence on top; then people.
  const options = useMemo<Option[]>(() => {
    const s: Option[] = series.map((x) => {
      const cadence = x.cadence ? CADENCE_HE[x.cadence] ?? x.cadence : null
      const next = x.nextDate ? `הבאה ${shortDate(x.nextDate)}` : 'אין מופע קרוב'
      return {
        kind: 'series' as const,
        id: x.id,
        name: x.title,
        subtitle: [cadence, next].filter(Boolean).join(' · '),
        sortKey: x.nextDate ? `0${x.nextDate}` : '1',
      }
    })
    s.sort((a, b) => a.sortKey.localeCompare(b.sortKey) || a.name.localeCompare(b.name, 'he'))
    const p: Option[] = people.map((x) => ({
      kind: 'person' as const,
      id: x.id,
      name: x.name,
      subtitle: [x.role, x.company].filter(Boolean).join(' · ') || 'אדם',
      sortKey: x.name,
    }))
    return [...s, ...p]
  }, [series, people])

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    return options
      .filter((o) => filter === 'all' || o.kind === filter)
      .filter((o) => !q || o.name.toLowerCase().includes(q) || o.subtitle.toLowerCase().includes(q))
      .slice(0, 40)
  }, [options, filter, query])

  useEffect(() => setActive(0), [query, filter])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const loading = peopleLoading || seriesLoading
  const canSave = body.trim().length > 0 && !!picked && !create.isPending

  function pick(o: Option) {
    setPicked(o)
    setError(null)
  }

  function save() {
    if (!canSave || !picked) return
    create.mutate({ body: body.trim(), ...(picked.kind === 'person' ? { personId: picked.id } : { seriesId: picked.id }) })
  }

  function onSearchKey(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => Math.min(i + 1, Math.max(results.length - 1, 0)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter' && results[active]) {
      e.preventDefault()
      pick(results[active])
    }
  }

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()} data-testid="topic-quick-add">
      <form
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="topic-quick-add-title"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <div className="flex items-start justify-between gap-3 mb-5">
          <div>
            <h2 id="topic-quick-add-title" className="text-lg font-bold tracking-tight">נושא לפגישה הבאה</h2>
            <p className="text-xs text-[#647399] mt-1">יופיע בעמוד הפגישה הבאה עם האדם, או בסדרה החוזרת.</p>
          </div>
          <button type="button" className="btn btn-ghost !p-2" onClick={onClose} aria-label="סגור">
            <X size={18} />
          </button>
        </div>

        <label className="label" htmlFor="topic-quick-add-body">מה רוצים להעלות?</label>
        <input
          id="topic-quick-add-body"
          ref={bodyRef}
          className="input mb-5"
          value={body}
          maxLength={500}
          placeholder="למשל: לשאול על התמחור"
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !picked) {
              e.preventDefault()
              searchRef.current?.focus()
            }
          }}
          data-testid="topic-quick-add-body"
        />

        <div className="label">עם מי, או באיזו פגישה חוזרת?</div>
        {picked ? (
          <div
            className="flex items-center gap-3 rounded-xl border border-[#2dd4bf]/50 bg-[#223052] px-3 py-2.5"
            data-testid="topic-picked"
          >
            <span className="text-[#2dd4bf] shrink-0">{picked.kind === 'series' ? <Repeat size={16} /> : <User size={16} />}</span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium truncate">{picked.name}</div>
              <div className="text-[11px] text-[#647399] truncate">{picked.subtitle}</div>
            </div>
            <button type="button" className="btn btn-ghost text-xs" onClick={() => { setPicked(null); setTimeout(() => searchRef.current?.focus(), 0) }}>
              שנה
            </button>
          </div>
        ) : (
          <div>
            <div className="relative mb-2.5">
              <Search size={16} className="absolute top-1/2 -translate-y-1/2 start-3 text-[#647399] pointer-events-none" />
              <input
                ref={searchRef}
                className="input !ps-9"
                value={query}
                placeholder="חיפוש לפי שם אדם או פגישה"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onSearchKey}
                role="combobox"
                aria-expanded="true"
                aria-controls="topic-quick-add-results"
                aria-label="חיפוש אדם או פגישה חוזרת"
                data-testid="topic-search"
              />
            </div>
            <div className="flex gap-1.5 mb-2.5" role="tablist" aria-label="סוג">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === f.id}
                  onClick={() => setFilter(f.id)}
                  className={`pill cursor-pointer ${filter === f.id ? '!border-[#2dd4bf]/60 !text-[#2dd4bf] !bg-[#223052]' : ''}`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <ul
              id="topic-quick-add-results"
              role="listbox"
              className="max-h-[248px] overflow-y-auto rounded-xl border border-[#29395d] bg-[#141f36] p-1"
            >
              {loading && <li className="px-3 py-3 text-xs text-[#647399]">טוען…</li>}
              {!loading && results.length === 0 && (
                <li className="px-3 py-3 text-xs text-[#647399]">לא נמצאו תוצאות{query ? ` ל"${query}"` : ''}.</li>
              )}
              {results.map((o, i) => (
                <li key={`${o.kind}:${o.id}`} role="option" aria-selected={i === active}>
                  <button
                    type="button"
                    onClick={() => pick(o)}
                    onMouseEnter={() => setActive(i)}
                    className={`w-full flex items-center gap-3 rounded-lg px-2.5 py-2 text-start transition-colors ${i === active ? 'bg-[#223052]' : ''}`}
                  >
                    <span className={`shrink-0 flex h-8 w-8 items-center justify-center rounded-full ${o.kind === 'series' ? 'bg-[#2dd4bf]/15 text-[#2dd4bf]' : 'bg-[#38bdf8]/15 text-[#38bdf8]'}`}>
                      {o.kind === 'series' ? <CalendarClock size={15} /> : <User size={15} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm truncate">{o.name}</span>
                      <span className="block text-[11px] text-[#647399] truncate">{o.subtitle}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {error && <div role="alert" className="text-xs text-red-400 mt-3">{error}</div>}

        <div className="flex justify-end gap-2 mt-6">
          <button type="button" className="btn btn-ghost" onClick={onClose}>ביטול</button>
          <button type="submit" className="btn btn-primary" disabled={!canSave} data-testid="topic-quick-add-save">
            {create.isPending ? 'שומר…' : 'הוסף נושא'}
          </button>
        </div>
      </form>
    </div>
  )
}
