'use client'

import { useState } from 'react'
import { trpc } from '@/lib/trpc'

export type TopicView = {
  id: string
  body: string
  note: string | null
  status: string
  deferredCount: number
  anchor: { kind: 'person' | 'series'; id: string; label: string }
}

/**
 * One "לדבר על" item. When `meetingId` is given the row can be closed out against that
 * meeting (discussed / deferred / converted); without it (person drawer, series card) it
 * only supports editing, dropping and deleting.
 */
export function TopicRow({
  topic,
  meetingId,
  showAnchor = true,
  deferredHere = false,
  onError,
}: {
  topic: TopicView
  meetingId?: string
  showAnchor?: boolean
  deferredHere?: boolean
  onError?: (message: string) => void
}) {
  const utils = trpc.useUtils()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(topic.body)

  const refresh = () => {
    void utils.meetingTopics.invalidate()
  }
  const fail = (e: { message: string }) => onError?.(e.message)

  const setStatus = trpc.meetingTopics.setStatus.useMutation({ onSuccess: refresh, onError: fail })
  const update = trpc.meetingTopics.update.useMutation({
    onSuccess: () => {
      setEditing(false)
      refresh()
    },
    onError: fail,
  })
  const remove = trpc.meetingTopics.delete.useMutation({ onSuccess: refresh, onError: fail })
  const convert = trpc.meetingTopics.convertToTask.useMutation({
    onSuccess: () => {
      refresh()
      void utils.tasks.invalidate()
    },
    onError: fail,
  })
  const busy = setStatus.isPending || update.isPending || remove.isPending || convert.isPending

  if (editing) {
    return (
      <form
        className="flex gap-2 items-center"
        onSubmit={(e) => {
          e.preventDefault()
          const body = draft.trim()
          if (body && body !== topic.body) update.mutate({ id: topic.id, body })
          else setEditing(false)
        }}
      >
        <input
          className="input flex-1 text-sm"
          value={draft}
          maxLength={500}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}
          aria-label="עריכת נושא"
        />
        <button type="submit" className="btn btn-primary text-xs" disabled={busy}>שמור</button>
        <button type="button" className="btn btn-ghost text-xs" onClick={() => setEditing(false)}>ביטול</button>
      </form>
    )
  }

  return (
    <div className="flex items-start gap-2.5 group" data-testid="meeting-topic">
      {meetingId && !deferredHere ? (
        <input
          type="checkbox"
          className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[#2dd4bf]"
          aria-label={`סמן "${topic.body}" כנדון`}
          disabled={busy}
          onChange={() => setStatus.mutate({ id: topic.id, action: 'discussed', meetingId })}
        />
      ) : (
        <span className="mt-1 h-4 w-4 shrink-0 text-center text-[11px] text-[#5a688c]" aria-hidden>•</span>
      )}

      <div className="min-w-0 flex-1">
        <div className="text-sm leading-snug">{topic.body}</div>
        {(showAnchor || topic.deferredCount >= 2 || topic.note) && (
          <div className="flex flex-wrap items-center gap-1.5 mt-1">
            {showAnchor && (
              <span className="pill text-[10px]">{topic.anchor.kind === 'person' ? '👤' : '🔁'} {topic.anchor.label}</span>
            )}
            {topic.deferredCount >= 2 && (
              <span className="pill text-[10px]" data-testid="topic-deferred-count">נדחה {topic.deferredCount} פעמים</span>
            )}
            {topic.note && <span className="text-[11px] text-[#5a688c]">{topic.note}</span>}
          </div>
        )}
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {meetingId && deferredHere && (
          <button
            type="button"
            className="btn btn-ghost text-xs"
            disabled={busy}
            onClick={() => setStatus.mutate({ id: topic.id, action: 'reopen' })}
          >
            בטל דחייה
          </button>
        )}
        {meetingId && !deferredHere && (
          <>
            <button
              type="button"
              className="btn btn-ghost text-xs"
              disabled={busy}
              onClick={() => setStatus.mutate({ id: topic.id, action: 'deferred', meetingId })}
            >
              דחה
            </button>
            <button
              type="button"
              className="btn btn-ghost text-xs"
              disabled={busy}
              onClick={() => convert.mutate({ id: topic.id, meetingId })}
            >
              למשימה
            </button>
          </>
        )}
        <details className="relative">
          <summary
            className="btn btn-ghost text-xs list-none cursor-pointer select-none"
            aria-label="עוד פעולות"
          >
            ⋯
          </summary>
          <div className="absolute end-0 z-20 mt-1 min-w-[140px] card p-1 flex flex-col text-sm shadow-lg">
            <button type="button" className="btn btn-ghost justify-start text-xs" onClick={() => { setDraft(topic.body); setEditing(true) }}>עריכה</button>
            <button
              type="button"
              className="btn btn-ghost justify-start text-xs"
              onClick={() => setStatus.mutate({ id: topic.id, action: 'dropped', meetingId })}
            >
              לא רלוונטי
            </button>
            <button type="button" className="btn btn-ghost justify-start text-xs text-red-400" onClick={() => remove.mutate({ id: topic.id })}>מחיקה</button>
          </div>
        </details>
      </div>
    </div>
  )
}
