'use client'

import { useMemo } from 'react'
import { trpc } from '@/lib/trpc'
import { MeetingPeoplePicker } from '@/components/ui/MeetingPeoplePicker'

/** An attendee missing from the confirmed list (e.g. a calendar guest awaiting review) still shows. */
function UnlistedAttendee({ personId }: { personId: string }) {
  const { data: person } = trpc.people.getById.useQuery({ id: personId })
  if (!person) return null
  return (
    <div className="flex gap-2.5 items-center">
      <div className="avatar w-[34px] h-[34px] text-[13px] shrink-0">{person.name[0]}</div>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{person.name}</div>
        <div className="text-[11px] text-[#5a688c]">לא מאושר עדיין</div>
      </div>
    </div>
  )
}

type PersonRow = {
  id: string
  name: string
  role?: string | null
  color?: string | null
  company?: string | null
  tags?: string | null
}

export function MeetingAttendees({
  meetingId,
  people,
  peopleIds,
}: {
  meetingId: string
  people: PersonRow[]
  peopleIds: string[]
}) {
  const utils = trpc.useUtils()

  const attach = trpc.meetings.attachPerson.useMutation({
    onSuccess: () => {
      void utils.meetings.getById.invalidate()
      void utils.meetings.list.invalidate()
      void utils.people.list.invalidate()
    },
  })

  const detach = trpc.meetings.detachPerson.useMutation({
    onSuccess: () => {
      void utils.meetings.getById.invalidate()
      void utils.meetings.list.invalidate()
    },
  })
  const createPerson = trpc.people.create.useMutation({
    onSuccess: () => {
      void utils.people.list.invalidate()
      void utils.people.listPaginated.invalidate()
    },
  })
  const options = useMemo(
    () => people.map((p) => ({ id: p.id, name: p.name, company: p.company, role: p.role, color: p.color })),
    [people],
  )

  function onPickerChange(ids: string[]) {
    for (const id of ids) if (!peopleIds.includes(id)) attach.mutate({ meetingId, personId: id })
    for (const id of peopleIds) if (!ids.includes(id)) detach.mutate({ meetingId, personId: id })
  }

  async function createForPicker(name: string) {
    const created = await createPerson.mutateAsync({ name })
    await attach.mutateAsync({ meetingId, personId: created.id })
    return created.id
  }

  const allTags = new Set<string>()
  people.forEach((person) => {
    person.tags?.split(',').forEach((tag) => {
      const trimmed = tag.trim()
      if (trimmed) allTags.add(trimmed)
    })
  })

  async function addTag(tag: string) {
    const tagged = people.filter((person) =>
      person.tags?.split(',').some((item) => item.trim() === tag),
    )
    try {
      for (const person of tagged) {
        if (peopleIds.includes(person.id)) continue
        await attach.mutateAsync({ meetingId, personId: person.id })
      }
    } catch {
      // mutation onError is not set; a failed tag add leaves the list unchanged
    }
  }

  return (
    <div className="card">
      <div className="text-xs font-semibold text-[#5a688c] mb-3 uppercase tracking-wider">משתתפים</div>

      {allTags.size > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {[...allTags].map((tag) => {
            const count = people.filter((person) =>
              person.tags?.split(',').some((item) => item.trim() === tag),
            ).length
            return (
              <button
                key={tag}
                type="button"
                onClick={() => void addTag(tag)}
                disabled={attach.isPending}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3 bg-teal-500/10 hover:bg-teal-500/20 text-teal-400 border border-teal-500/30 hover:border-teal-500/50 rounded-lg text-xs font-medium transition-all disabled:opacity-50"
              >
                + {tag}
                <span className="text-[10px] opacity-70">({count})</span>
              </button>
            )
          })}
        </div>
      )}

      <div className="mb-3">
        <MeetingPeoplePicker
          people={options}
          selectedIds={peopleIds}
          onChange={onPickerChange}
          label="הוספת משתתפים"
          emptyText="עדיין אין משתתפים בפגישה"
          onCreate={createForPicker}
          creating={createPerson.isPending || attach.isPending}
        />
      </div>

      {/* Listed attendees show as removable chips in the picker; guests not yet confirmed show here. */}
      <div className="space-y-2">
        {peopleIds
          .filter((pid) => !people.some((item) => item.id === pid))
          .map((pid) => <UnlistedAttendee key={pid} personId={pid} />)}
      </div>
    </div>
  )
}
