'use client'

import { trpc } from '@/lib/trpc'
import { TaskModal } from '@/components/Modals/TaskModal'
import { notionPeopleSyncMessage } from '@/lib/notion-people-sync-message'

/**
 * The same "משימה חדשה" dialog the tasks page opens, for the global + button. It loads its own
 * option lists, and only while open, so it costs nothing on pages that never use it.
 */
export function GlobalTaskModal({
  open,
  onClose,
  onMessage,
}: {
  open: boolean
  onClose: () => void
  /** Called with a short status line (task added, Notion warnings). */
  onMessage: (message: string) => void
}) {
  const enabled = { enabled: open }
  const { data: people = [] } = trpc.people.list.useQuery(undefined, enabled)
  const { data: meetings = [] } = trpc.meetings.list.useQuery(undefined, enabled)
  const { data: projects = [] } = trpc.projects.list.useQuery(undefined, enabled)
  const { data: workspaces = [] } = trpc.workspaces.list.useQuery(undefined, enabled)
  const utils = trpc.useUtils()

  return (
    <TaskModal
      open={open}
      onClose={onClose}
      people={people}
      meetings={meetings.map((m) => ({ id: m.id, title: m.title }))}
      projects={projects.map((p) => ({ id: p.id, name: p.name, workspaceId: (p as { workspaceId?: string | null }).workspaceId ?? null }))}
      workspaces={workspaces.map((w) => ({
        id: w.id,
        name: w.name,
        hasNotionLink: ((w as { notionDatabases?: unknown[] }).notionDatabases?.length ?? 0) > 0,
      }))}
      onCreated={(sync) => {
        utils.tasks.list.invalidate()
        onMessage(sync && !sync.ok ? 'נוספה משימה, אבל לא נוצרה ב-Notion' : 'נוספה משימה')
      }}
      onPeopleSync={(sync) => {
        const message = notionPeopleSyncMessage(sync)
        if (message) onMessage(message)
      }}
    />
  )
}
