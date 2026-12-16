'use client'

import { useMemo, useState } from 'react'
import { trpc } from '@/lib/trpc'
import { TopicRow } from './TopicRow'
import { AddTopicForm, type TopicAnchorOption } from './AddTopicForm'

/**
 * "לדבר על" — the owner's private list of things to raise in this meeting, drawn from
 * topics anchored to the meeting's series or any of its attendees. Always rendered so a
 * topic can be added from here; it just stays quiet when there's nothing to show.
 */
export function MeetingTopics({
  meetingId,
  seriesLabel,
  attendees,
}: {
  meetingId: string
  seriesLabel: string
  attendees: { id: string; name: string }[]
}) {
  const { data } = trpc.meetingTopics.listForMeeting.useQuery({ meetingId }, { enabled: !!meetingId })
  const [error, setError] = useState<string | null>(null)
  const [showHandled, setShowHandled] = useState(false)

  const options = useMemo<TopicAnchorOption[]>(() => {
    const list: TopicAnchorOption[] = []
    // A recurring meeting comes first: a topic written here is for its next occurrence, whoever attends.
    if (data?.recurring) list.push({ kind: 'recurring-meeting', id: meetingId, label: seriesLabel })
    for (const a of attendees) list.push({ kind: 'person', id: a.id, label: a.name })
    return list
  }, [data?.recurring, meetingId, seriesLabel, attendees])

  const open = data?.open ?? []
  const pending = data?.pending ?? []
  const deferred = data?.deferred ?? []
  const handled = data?.handled ?? []

  return (
    <div className="card mb-4" data-testid="meeting-topics">
      <div className="flex justify-between items-center gap-2 mb-2.5">
        <div className="text-xs font-semibold text-[#5a688c] uppercase tracking-wider">לדבר על</div>
        {open.length + pending.length > 0 && <span className="pill text-[10px]">{open.length + pending.length}</span>}
      </div>

      {error && (
        <div role="alert" className="text-xs text-red-400 mb-2">
          {error}{' '}
          <button type="button" className="underline" onClick={() => setError(null)}>סגור</button>
        </div>
      )}

      {open.length > 0 && (
        <div className="flex flex-col gap-2.5 mb-3">
          {open.map((t) => (
            <TopicRow key={t.id} topic={t} meetingId={meetingId} onError={setError} />
          ))}
        </div>
      )}

      {deferred.length > 0 && (
        <div className="mb-3">
          <div className="text-[11px] text-[#5a688c] mb-1.5">נדחו לפגישה הבאה</div>
          <div className="flex flex-col gap-2 opacity-70">
            {deferred.map((t) => (
              <TopicRow key={t.id} topic={t} meetingId={meetingId} deferredHere onError={setError} />
            ))}
          </div>
        </div>
      )}

      {pending.length > 0 && (
        <div className="mb-3">
          <div className="text-[11px] text-[#5a688c] mb-1.5">ממתינים לפגישה הבאה</div>
          <div className="flex flex-col gap-2.5" data-testid="pending-topics">
            {pending.map((t) => (
              <TopicRow key={t.id} topic={t} onError={setError} />
            ))}
          </div>
        </div>
      )}

      <AddTopicForm
        options={options}
        placeholder={data && !data.upcoming ? 'מה להעלות בפגישה הבאה?' : undefined}
        onError={setError}
      />

      {handled.length > 0 && (
        <div className="mt-3">
          <button
            type="button"
            className="text-[11px] text-[#5a688c] underline"
            onClick={() => setShowHandled((v) => !v)}
            aria-expanded={showHandled}
          >
            טופלו בפגישה ({handled.length})
          </button>
          {showHandled && (
            <div className="flex flex-col gap-2 mt-2">
              {handled.map((t) => (
                <div key={t.id} className="flex items-start gap-2 text-sm text-[#97a4c2]" data-testid="handled-topic">
                  <span aria-hidden className="mt-0.5 text-[11px]">{t.status === 'converted' ? '→' : t.status === 'dropped' ? '×' : '✓'}</span>
                  <span className={t.status === 'dropped' ? 'line-through' : ''}>{t.body}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
