'use client'

import { useState } from 'react'
import { trpc } from '@/lib/trpc'

/** `recurring-meeting` = "the next meeting of this recurring meeting": sent as `meetingId`, the server finds or builds its series. */
export type TopicAnchorOption = { kind: 'person' | 'series' | 'recurring-meeting'; id: string; label: string }

const keyOf = (a: TopicAnchorOption) => `${a.kind}:${a.id}`

/**
 * Text + anchor picker. With a single option the picker is hidden; Enter adds.
 * Never depends on any agent — adding a topic is a plain mutation.
 */
export function AddTopicForm({
  options,
  placeholder = 'מה רוצים להעלות בפגישה?',
  onAdded,
  onError,
}: {
  options: TopicAnchorOption[]
  placeholder?: string
  onAdded?: () => void
  onError?: (message: string) => void
}) {
  const utils = trpc.useUtils()
  const [body, setBody] = useState('')
  const [anchorKey, setAnchorKey] = useState('')
  const selected = options.find((o) => keyOf(o) === anchorKey) ?? options[0]

  const create = trpc.meetingTopics.create.useMutation({
    onSuccess: () => {
      setBody('')
      void utils.meetingTopics.invalidate()
      onAdded?.()
    },
    onError: (e) => onError?.(e.message),
  })

  if (options.length === 0) {
    return <div className="text-xs text-[#5a688c]">כדי להוסיף נושא, הוסיפו משתתף לפגישה או שייכו אותה לסדרה.</div>
  }

  return (
    <form
      className="flex gap-2 items-center flex-wrap"
      onSubmit={(e) => {
        e.preventDefault()
        const text = body.trim()
        if (!text || !selected) return
        create.mutate({
          body: text,
          ...(selected.kind === 'person'
            ? { personId: selected.id }
            : selected.kind === 'series'
              ? { seriesId: selected.id }
              : { meetingId: selected.id }),
        })
      }}
    >
      <input
        className="input flex-1 min-w-[160px] text-sm"
        value={body}
        maxLength={500}
        placeholder={placeholder}
        onChange={(e) => setBody(e.target.value)}
        aria-label="נושא חדש לדבר עליו"
        data-testid="topic-input"
      />
      {options.length > 1 && (
        <select
          className="input text-sm w-auto"
          value={selected ? keyOf(selected) : ''}
          onChange={(e) => setAnchorKey(e.target.value)}
          aria-label="עם מי / באיזו סדרה"
        >
          {options.map((o) => (
            <option key={keyOf(o)} value={keyOf(o)}>
              {o.kind === 'person' ? o.label : `פגישה חוזרת: ${o.label}`}
            </option>
          ))}
        </select>
      )}
      <button type="submit" className="btn btn-primary text-xs" disabled={!body.trim() || create.isPending} data-testid="topic-add">
        הוסף
      </button>
    </form>
  )
}
