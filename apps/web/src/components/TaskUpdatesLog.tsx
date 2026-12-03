'use client'

import { useState } from 'react'
import { trpc } from '@/lib/trpc'

function formatWhen(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('he-IL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/** Dated progress notes on a task ("דיברתי עם דני והוא יעבוד על זה"). Local to ARO, newest first. */
export function TaskUpdatesLog({ taskId }: { taskId: string }) {
  const utils = trpc.useUtils()
  const { data: updates = [] } = trpc.tasks.listUpdates.useQuery({ taskId })
  const [draft, setDraft] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editText, setEditText] = useState('')
  const refresh = () => {
    utils.tasks.listUpdates.invalidate({ taskId })
    utils.tasks.list.invalidate()
    utils.tasks.getById.invalidate({ id: taskId })
  }
  const add = trpc.tasks.addUpdate.useMutation({ onSuccess: () => { setDraft(''); refresh() } })
  const edit = trpc.tasks.editUpdate.useMutation({ onSuccess: () => { setEditingId(null); refresh() } })
  const del = trpc.tasks.deleteUpdate.useMutation({ onSuccess: refresh })

  return (
    <div data-testid="task-updates">
      <label className="label" htmlFor="task-update-draft">עדכונים</label>
      <div className="flex gap-2 items-start">
        <textarea
          id="task-update-draft"
          className="input flex-1 min-h-[44px]"
          dir="auto"
          rows={2}
          placeholder="למשל: דיברתי עם דני והוא יעבוד על זה"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button
          type="button"
          className="btn btn-ghost shrink-0"
          disabled={!draft.trim() || add.isPending}
          onClick={() => add.mutate({ taskId, body: draft.trim() })}
        >
          הוסף
        </button>
      </div>
      {add.error && <p className="mt-1 text-xs text-[#fb7185]">לא הצלחנו לשמור את העדכון. נסה שוב.</p>}
      {updates.length > 0 && (
        <ul className="mt-3 space-y-2">
          {updates.map((u) => (
            <li key={u.id} className="rounded-lg border border-[#2f4368] bg-[#1a2740] px-3 py-2">
              <div className="flex items-center justify-between gap-2 text-[11px] text-[#647399]">
                <span>{formatWhen(u.createdAt)}</span>
                <span className="flex gap-2">
                  <button type="button" className="hover:text-[#eef3fb]" onClick={() => { setEditingId(u.id); setEditText(u.body) }}>ערוך</button>
                  <button type="button" className="hover:text-[#fb7185]" onClick={() => del.mutate({ id: u.id })}>מחק</button>
                </span>
              </div>
              {editingId === u.id ? (
                <div className="mt-1 flex gap-2 items-start">
                  <textarea className="input flex-1" dir="auto" rows={2} value={editText} onChange={(e) => setEditText(e.target.value)} />
                  <button type="button" className="btn btn-primary shrink-0" disabled={!editText.trim()} onClick={() => edit.mutate({ id: u.id, body: editText.trim() })}>שמור</button>
                </div>
              ) : (
                <p className="mt-1 text-sm whitespace-pre-wrap break-words" dir="auto">{u.body}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
