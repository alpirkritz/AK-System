'use client'

import Link from 'next/link'

export type TaskOriginView = {
  kind: string
  label: string
  snippet?: string | null
  meetingId?: string | null
}

const ICON: Record<string, string> = {
  slack: '💬',
  whatsapp: '📱',
  email: '✉️',
  voice: '🎙️',
  meeting: '◈',
  notion: '🔗',
  manual: '✎',
}

/** Where a task came from: a chat, a meeting, Notion, or typed by hand. Manual is not shown on rows. */
export function TaskOriginChip({ origin, showManual = false }: { origin?: TaskOriginView | null; showManual?: boolean }) {
  if (!origin) return null
  if (origin.kind === 'manual' && !showManual) return null
  const chip = (
    <span className="pill text-[11px] max-w-[16rem] inline-flex items-center gap-1" title={origin.snippet ?? origin.label} data-testid="task-origin">
      <span aria-hidden>{ICON[origin.kind] ?? '•'}</span>
      <span className="truncate">{origin.label}</span>
    </span>
  )
  if (origin.kind === 'meeting' && origin.meetingId) {
    return <Link href={`/meetings/${origin.meetingId}`} className="no-underline min-w-0">{chip}</Link>
  }
  return chip
}
