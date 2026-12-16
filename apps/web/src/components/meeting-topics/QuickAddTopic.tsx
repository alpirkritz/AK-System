'use client'

import { useEffect, useRef, useState } from 'react'
import { trpc } from '@/lib/trpc'

/**
 * Header button: capture a "לדבר על" topic from anywhere, before the meeting even exists.
 * Plain text + a person or series; no AI involved.
 */
export function QuickAddTopic() {
  const [open, setOpen] = useState(false)
  const [body, setBody] = useState('')
  const [anchor, setAnchor] = useState('')
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const utils = trpc.useUtils()

  const { data: people = [] } = trpc.people.list.useQuery(undefined, { enabled: open, staleTime: 30_000 })
  const { data: series = [] } = trpc.meetings.listSeries.useQuery(undefined, { enabled: open, staleTime: 30_000 })

  const create = trpc.meetingTopics.create.useMutation({
    onSuccess: () => {
      setBody('')
      setMessage({ kind: 'ok', text: 'נוסף' })
      void utils.meetingTopics.invalidate()
    },
    onError: (e) => setMessage({ kind: 'error', text: e.message }),
  })

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  function submit(e: React.FormEvent) {
    e.preventDefault()
    const text = body.trim()
    if (!text || !anchor) return
    const [kind, id] = anchor.split(':')
    create.mutate({ body: text, ...(kind === 'person' ? { personId: id } : { seriesId: id }) })
  }

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        className="btn btn-ghost text-xs"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v)
          setMessage(null)
        }}
        data-testid="quick-add-topic-button"
      >
        💬 לדבר על…
      </button>
      {open && (
        <form
          onSubmit={submit}
          role="dialog"
          aria-label="הוספת נושא לפגישה"
          className="card absolute end-0 top-full mt-2 z-50 w-[min(92vw,340px)] p-3 flex flex-col gap-2 shadow-lg"
          data-testid="quick-add-topic"
        >
          <input
            className="input text-sm"
            value={body}
            maxLength={500}
            autoFocus
            placeholder="מה רוצים להעלות?"
            aria-label="נושא"
            onChange={(e) => setBody(e.target.value)}
          />
          <select className="input text-sm" value={anchor} onChange={(e) => setAnchor(e.target.value)} aria-label="עם מי / באיזו סדרה">
            <option value="">בחרו אדם או סדרה…</option>
            {series.length > 0 && (
              <optgroup label="סדרות פגישות">
                {series.map((s) => (
                  <option key={s.id} value={`series:${s.id}`}>{s.title}</option>
                ))}
              </optgroup>
            )}
            <optgroup label="אנשים">
              {people.map((p) => (
                <option key={p.id} value={`person:${p.id}`}>{p.name}</option>
              ))}
            </optgroup>
          </select>
          <div className="flex items-center justify-between gap-2">
            <span
              className={`text-xs ${message?.kind === 'error' ? 'text-red-400' : 'text-[#2dd4bf]'}`}
              role={message?.kind === 'error' ? 'alert' : 'status'}
            >
              {message?.text}
            </span>
            <button type="submit" className="btn btn-primary text-xs" disabled={!body.trim() || !anchor || create.isPending}>
              הוסף
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
