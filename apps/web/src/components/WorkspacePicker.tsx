'use client'

import { trpc } from '@/lib/trpc'

/** Grouped world select. The world itself is selectable; its workspaces sit under it. */
export function WorkspacePicker({
  id,
  value,
  onChange,
  disabled,
  className,
  worldsOnly = false,
}: {
  id?: string
  value: string
  onChange: (id: string) => void
  disabled?: boolean
  className?: string
  /** Tasks, projects and meetings belong to a world, never to a sub-world: list worlds only. */
  worldsOnly?: boolean
}) {
  const { data: tree = [] } = trpc.workspaces.tree.useQuery(undefined, { staleTime: 60_000 })
  if (worldsOnly) {
    // A legacy value pointing at a sub-world shows as its world.
    const shown = tree.find((w: { id: string; children: { id: string }[] }) => w.children.some((c) => c.id === value))?.id ?? value
    return (
      <select id={id} className={className ?? 'select'} value={shown} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <option value="">ללא עולם</option>
        {tree.map((world: { id: string; name: string }) => (
          <option key={world.id} value={world.id}>{world.name}</option>
        ))}
      </select>
    )
  }
  return (
    <select
      id={id}
      className={className ?? 'select'}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">ללא עולם</option>
      {tree.map((world: { id: string; name: string; children: { id: string; name: string }[] }) => (
        <optgroup key={world.id} label={world.name}>
          <option value={world.id}>{world.name}</option>
          {world.children.map((child) => (
            <option key={child.id} value={child.id}>
              {child.name}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  )
}
