'use client'

import { useEffect, useRef } from 'react'
import { trpc } from '@/lib/trpc'

type Props = {
  /** The task's world (never a sub-world). */
  worldId: string
  subWorldId: string
  syncToNotion: boolean
  onSubWorldChange: (id: string) => void
  onSyncChange: (on: boolean) => void
  /** New task: the switch starts from the destination's default whenever the destination changes. */
  applyDefault?: boolean
  /** The task is already a Notion page: board and switch are read-only. */
  lockedBoard?: string | null
  disabled?: boolean
}

/**
 * Sub-world tag + "sync to Notion" switch. A sub-world is a Notion board, so the switch only
 * shows when the chosen sub-world (or the world itself) has a linked database.
 * Spec: docs/specs/world-membership-vs-notion-target.md
 */
export function TaskSyncControls({
  worldId,
  subWorldId,
  syncToNotion,
  onSubWorldChange,
  onSyncChange,
  applyDefault = false,
  lockedBoard = null,
  disabled,
}: Props) {
  const { data: tree = [] } = trpc.workspaces.tree.useQuery(undefined, { staleTime: 60_000 })
  const { data: destinations = [] } = trpc.workspaces.destinationsForWorld.useQuery(
    { worldId },
    { enabled: !!worldId, staleTime: 30_000 },
  )
  const subWorlds = tree.find((w: { id: string }) => w.id === worldId)?.children ?? []
  // The sub-world's board, else the world's own databases.
  const destination = destinations.find((d) => d.id === (subWorldId || worldId))
  const destKey = `${worldId}|${subWorldId}|${destination?.id ?? ''}|${destination?.pushDefault ? 1 : 0}`
  const lastKey = useRef<string | null>(null)

  useEffect(() => {
    if (!applyDefault || lockedBoard) return
    if (lastKey.current === destKey) return
    lastKey.current = destKey
    onSyncChange(Boolean(destination?.pushDefault))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destKey, applyDefault, lockedBoard])

  if (lockedBoard) {
    return (
      <div className="text-xs text-[#38bdf8]" data-testid="task-sync-locked">
        ב-Notion · {lockedBoard}
        <span className="text-[#647399]"> — המשימה נשארת בלוח שלה</span>
      </div>
    )
  }
  if (!worldId || (subWorlds.length === 0 && !destination)) return null

  return (
    <div className="space-y-2" data-testid="task-sync-controls">
      {subWorlds.length > 0 && (
        <div>
          <label className="label" htmlFor="task-subworld">תת-עולם</label>
          <select
            id="task-subworld"
            className="select"
            value={subWorldId}
            disabled={disabled}
            onChange={(e) => onSubWorldChange(e.target.value)}
          >
            <option value="">ללא תת-עולם</option>
            {subWorlds.map((c: { id: string; name: string }) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>
      )}
      {destination ? (
        <label className="flex items-center gap-2 text-sm cursor-pointer" htmlFor="task-sync">
          <input
            id="task-sync"
            type="checkbox"
            checked={syncToNotion}
            disabled={disabled}
            onChange={(e) => onSyncChange(e.target.checked)}
          />
          <span>סנכרן ל-Notion</span>
          <span className="text-xs text-[#647399]">({destination.name})</span>
        </label>
      ) : null}
      {syncToNotion && destination && (
        <p className="text-xs text-[#38bdf8]">המשימה תיווצר גם ב-Notion ({destination.name})</p>
      )}
    </div>
  )
}
