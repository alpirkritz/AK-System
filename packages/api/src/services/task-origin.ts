/**
 * Where a task came from, derived from links that already exist — no stored column.
 * Precedence: an accepted commitment (the chat it was promised in) → the meeting it was
 * opened from → Notion → created by hand.
 * Spec: docs/specs/world-membership-vs-notion-target.md (A. Task origin)
 */
export type TaskOriginKind =
  | 'slack'
  | 'whatsapp'
  | 'email'
  | 'voice'
  | 'meeting'
  | 'notion'
  | 'manual'

export interface TaskOrigin {
  kind: TaskOriginKind
  /** Short Hebrew label for a chip, e.g. "וואטסאפ · קבוצת X". */
  label: string
  /** The quoted message the commitment was cut from, when there is one. */
  snippet: string | null
  /** The meeting this task belongs to, so the UI can link to it. */
  meetingId: string | null
}

export interface OriginCommitment {
  source: string
  sourceChatName: string | null
  sourceSnippet: string | null
}

export interface OriginTask {
  source: string
  meetingId: string | null
  notionDb: string | null
  /** Optional name of the sub-world the Notion database belongs to. */
  subWorldName?: string | null
}

const WITH_CHAT = (prefix: string, chat: string | null) => (chat ? `${prefix} · ${chat}` : prefix)

export function resolveTaskOrigin(
  task: OriginTask,
  commitment: OriginCommitment | null | undefined,
  meetingTitle: string | null | undefined,
): TaskOrigin {
  if (commitment) {
    const snippet = commitment.sourceSnippet?.trim() || null
    const chat = commitment.sourceChatName?.trim() || null
    switch (commitment.source) {
      case 'slack_channel':
        return { kind: 'slack', label: WITH_CHAT('Slack', chat), snippet, meetingId: task.meetingId }
      case 'whatsapp_dm':
        return { kind: 'whatsapp', label: WITH_CHAT('וואטסאפ', chat), snippet, meetingId: task.meetingId }
      case 'whatsapp_group':
        return { kind: 'whatsapp', label: WITH_CHAT('וואטסאפ · קבוצה', chat), snippet, meetingId: task.meetingId }
      case 'email':
        return { kind: 'email', label: WITH_CHAT('מייל', chat), snippet, meetingId: task.meetingId }
      case 'voice':
        return { kind: 'voice', label: 'הקלטה קולית', snippet, meetingId: task.meetingId }
      case 'meeting_analysis':
        return {
          kind: 'meeting',
          label: WITH_CHAT('פגישה', meetingTitle ?? null),
          snippet,
          meetingId: task.meetingId,
        }
      // 'manual' commitments (added by hand on the waiting list) fall through.
    }
  }
  if (task.meetingId) {
    return { kind: 'meeting', label: WITH_CHAT('פגישה', meetingTitle ?? null), snippet: null, meetingId: task.meetingId }
  }
  if (task.source === 'notion') {
    const board = task.subWorldName ?? task.notionDb
    return { kind: 'notion', label: WITH_CHAT('Notion', board ?? null), snippet: null, meetingId: null }
  }
  return { kind: 'manual', label: 'נוצרה ידנית', snippet: null, meetingId: null }
}
