'use client'

import { useState } from 'react'
import { trpc } from '@/lib/trpc'
import { TopicRow } from './TopicRow'
import { AddTopicForm } from './AddTopicForm'

/** Open "לדבר על" topics for one person, with a quick add. Used in the person drawer. */
export function PersonTopics({ personId, personName }: { personId: string; personName: string }) {
  const { data: topics = [] } = trpc.meetingTopics.listForPerson.useQuery({ personId })
  const [error, setError] = useState<string | null>(null)

  return (
    <section className="mb-5" data-testid="person-topics">
      <h3 className="text-[11px] font-semibold text-[#5a688c] uppercase tracking-wider mb-2">
        לדבר על בפגישה הבאה
      </h3>
      {error && <div role="alert" className="text-xs text-red-400 mb-2">{error}</div>}
      {topics.length > 0 && (
        <div className="flex flex-col gap-2.5 mb-3">
          {topics.map((t) => (
            <TopicRow key={t.id} topic={t} showAnchor={false} onError={setError} />
          ))}
        </div>
      )}
      <AddTopicForm
        options={[{ kind: 'person', id: personId, label: personName }]}
        placeholder={`מה להעלות עם ${personName}?`}
        onError={setError}
      />
    </section>
  )
}
