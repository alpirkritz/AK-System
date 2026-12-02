'use client'

import { useState } from 'react'
import { ChevronDown, ChevronLeft } from 'lucide-react'
import { trpc } from '@/lib/trpc'
import { PersonAliases } from '@/components/people/PersonAliases'

type Member = {
  personId: string
  name: string
  aliases: string[]
  title: string | null
  location: string | null
  employmentType: string | null
  stakeholderNotes: string | null
  managerId: string | null
}

/** Org chart of one world: reporting tree, with title, personal notes and nicknames editable per person. */
function WorldChart({ worldId, worldName }: { worldId: string; worldName: string }) {
  const utils = trpc.useUtils()
  const { data: chart, isLoading } = trpc.orgChart.tree.useQuery({ worldId })
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState<string | null>(null)

  if (isLoading || !chart) return <div className="card"><div className="skeleton h-5 w-1/2" /></div>
  const members = chart.members as Member[]
  const byId = new Map(members.map((m) => [m.personId, m]))
  const roots = members.filter((m) => !m.managerId || !byId.has(m.managerId))
  const kids = (id: string) => members.filter((m) => m.managerId === id)
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const render = (m: Member, depth: number, seen: Set<string>): React.ReactNode => {
    if (seen.has(m.personId)) return null
    seen.add(m.personId)
    const children = kids(m.personId)
    const expanded = open.has(m.personId) || depth < 2
    return (
      <div key={m.personId}>
        <div className="task-row" style={{ paddingInlineStart: depth * 18 }} data-testid={`org-member-${m.personId}`}>
          {children.length > 0 ? (
            <button type="button" className="icon-btn" aria-label="הרחב / כווץ" onClick={() => toggle(m.personId)}>
              {expanded ? <ChevronDown size={16} /> : <ChevronLeft size={16} />}
            </button>
          ) : (
            <span style={{ width: 28 }} />
          )}
          <button type="button" className="flex-1 min-w-0 text-start" onClick={() => setEditing(editing === m.personId ? null : m.personId)}>
            <div className="text-sm text-[#eef3fb]">
              {m.name}
              {m.personId === chart.selfId && <span className="pill text-[11px] ms-2">אתה</span>}
              {m.employmentType === 'contractor' && <span className="pill text-[11px] ms-2">קבלן</span>}
            </div>
            <div className="text-[11px] text-[#647399] truncate">
              {m.title || 'תפקיד לא הוגדר'}
              {m.location && m.location !== 'Israel' ? ` · ${m.location}` : ''}
              {m.aliases.length ? ` · ${m.aliases.join(', ')}` : ''}
            </div>
          </button>
          {children.length > 0 && <span className="text-[11px] text-[#647399]">{children.length}</span>}
        </div>
        {editing === m.personId && (
          <MemberEditor member={m} members={members} worldId={worldId} onSaved={() => utils.orgChart.tree.invalidate({ worldId })} />
        )}
        {expanded && children.map((c) => render(c, depth + 1, seen))}
      </div>
    )
  }

  const seen = new Set<string>()
  return (
    <div className="mt-4" data-testid={`org-chart-${worldId}`}>
      <h3 className="text-sm font-bold text-[#b8c4dc] mb-2">
        {worldName} · {members.length} אנשים
      </h3>
      <div className="card py-1 px-2">{roots.map((r) => render(r, 0, seen))}</div>
    </div>
  )
}

function MemberEditor({ member, members, worldId, onSaved }: { member: Member; members: Member[]; worldId: string; onSaved: () => void }) {
  const [manager, setManager] = useState(member.managerId ?? '')
  // Nobody below this person can be chosen as their manager (that would loop the chart).
  const below = new Set<string>([member.personId])
  for (let grew = true; grew; ) {
    grew = false
    for (const m of members) if (m.managerId && below.has(m.managerId) && !below.has(m.personId)) { below.add(m.personId); grew = true }
  }
  const options = members.filter((m) => !below.has(m.personId)).sort((a, b) => a.name.localeCompare(b.name))
  const [title, setTitle] = useState(member.title ?? '')
  const [notes, setNotes] = useState(member.stakeholderNotes ?? '')
  const save = trpc.orgChart.updateMember.useMutation({ onSuccess: onSaved })
  return (
    <div className="card m-2 space-y-3" dir="rtl">
      <label className="block text-xs text-[#8d9bc0]">
        תפקיד
        <input className="input mt-1 w-full" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="למשל VP R&D" />
      </label>
      <label className="block text-xs text-[#8d9bc0]">
        מנהל
        <select className="input mt-1 w-full" value={manager} onChange={(e) => setManager(e.target.value)} data-testid="org-manager-select">
          <option value="">ללא מנהל</option>
          {options.map((m) => (
            <option key={m.personId} value={m.personId}>
              {m.name}
              {m.title ? ` — ${m.title}` : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-xs text-[#8d9bc0]">
        דגש אישי (הוגו והסיכומים ישתמשו בזה)
        <textarea className="input mt-1 w-full" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="למשל: מעדיף עדכונים קצרים" />
      </label>
      <div>
        <div className="text-xs text-[#8d9bc0] mb-1">כינויים (דוד, טינקו, Tinko …)</div>
        <PersonAliases personId={member.personId} />
      </div>
      <button
        type="button"
        className="btn btn-primary text-xs py-1 px-3"
        disabled={save.isPending}
        onClick={() => save.mutate({ personId: member.personId, worldId, title, stakeholderNotes: notes, reportsToPersonId: manager || null })}
      >
        {save.isPending ? 'שומר…' : 'שמור'}
      </button>
      {save.error && <span className="text-xs text-red-300 ms-2" role="alert">{save.error.message}</span>}
      {save.isSuccess && <span className="text-xs text-[#2dd4bf] ms-2">נשמר</span>}
    </div>
  )
}

export function OrgChartPanel() {
  const { data: worlds = [] } = trpc.orgChart.worlds.useQuery()
  const { data: workspaces = [] } = trpc.workspaces.list.useQuery()
  if (worlds.length === 0) return null
  const name = (id: string, fallback: string) => workspaces.find((w) => w.id === id)?.name ?? fallback
  return (
    <div className="mt-8">
      <h2 className="text-sm font-bold text-[#b8c4dc]">Org chart</h2>
      <p className="text-xs text-[#5a688c] mt-1">
        מבנה הדיווח לכל עולם. הוגו וכל סיכומי השיחות משתמשים בו כדי להבין מי כל אדם ביחס אליך. הוא חל רק על העולם שלו.
      </p>
      {worlds.map((w) => (
        <WorldChart key={w.id} worldId={w.id} worldName={name(w.id, w.name)} />
      ))}
    </div>
  )
}
