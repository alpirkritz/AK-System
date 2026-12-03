export type NotificationBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'bullet'; text: string }
  | { kind: 'numbered'; marker: string; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'env'; label: string; color: string }

/** Release environment circles (see `releaseEnv` in the release-notes service) and their badge colors. */
export const ENV_COLORS: Record<string, string> = { '🔴': '#ef4444', '🟡': '#f59e0b', '🟢': '#22c55e', '⚪': '#94a3b8' }

/** `🔴 PROD · Release notes — …` → the environment badge and the rest of the title; null for other titles. */
export function parseEnvTitle(title: string): { label: string; color: string; rest: string } | null {
  const m = /^(🔴|🟡|🟢|⚪) (\S+) · (.+)$/u.exec(title)
  return m ? { label: m[2]!, color: ENV_COLORS[m[1]!]!, rest: m[3]! } : null
}

/** Drop inline emphasis markers; the renderer conveys emphasis with styling. */
function stripInline(text: string): string {
  return text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1').replace(/`/g, '').trim()
}

/**
 * Parse an agent brief into renderable blocks. Agents emit markdown, and WhatsApp
 * renders it, so showing raw `##` and `*` in the app reads as broken by
 * comparison. This covers the subset the agents actually produce — headings,
 * bullets, numbered steps — rather than pulling in a full markdown renderer.
 */
export function parseNotificationBody(body: string): NotificationBlock[] {
  const blocks: NotificationBlock[] = []

  for (const raw of body.split('\n')) {
    const line = raw.trim()
    if (!line) continue

    const env = /^(🔴|🟡|🟢|⚪) \*סביבה: (.+)\* (?:🔴|🟡|🟢|⚪)$/u.exec(line)
    if (env) {
      blocks.push({ kind: 'env', label: env[2]!, color: ENV_COLORS[env[1]!]! })
      continue
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      const depth = heading[1]!.length
      blocks.push({
        kind: 'heading',
        level: depth === 1 ? 1 : depth === 2 ? 2 : 3,
        text: stripInline(heading[2]!),
      })
      continue
    }

    // WhatsApp-style bold-only line (`*#general*`) is a section label.
    const waBold = /^\*([^*]+)\*:?$/.exec(line)
    if (waBold) {
      blocks.push({ kind: 'heading', level: 3, text: waBold[1]!.trim() })
      continue
    }

    const bullet = /^(?:[-*+•·]\s+)(.*)$/.exec(line)
    if (bullet) {
      blocks.push({ kind: 'bullet', text: stripInline(bullet[1]!) })
      continue
    }

    const numbered = /^(\d+)[.)]\s+(.*)$/.exec(line)
    if (numbered) {
      blocks.push({ kind: 'numbered', marker: numbered[1]!, text: stripInline(numbered[2]!) })
      continue
    }

    blocks.push({ kind: 'paragraph', text: stripInline(line) })
  }

  return blocks
}
