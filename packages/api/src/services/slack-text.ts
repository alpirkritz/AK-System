/** Slack mrkdwn → readable text: mentions become @Name, links their label, entities decoded. */
export function plainSlackText(text: string, nameOf: (userId: string) => string): string {
  return text
    .replace(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g, (_, id: string) => `@${nameOf(id) || id}`)
    .replace(/<#[CG][A-Z0-9]+\|([^>]*)>/g, (_, name: string) => `#${name}`)
    .replace(/<!(here|channel|everyone)[^>]*>/g, '@$1')
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, '$2')
    .replace(/<(https?:[^>]+)>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim()
}

/**
 * Org-wide channels nobody wants watched by default (general, random, announcements…).
 * Slack's own `is_general` flag wins when we have it; otherwise the name decides.
 */
const BROAD_NAME = /^(general|random|announce|announcements?|all[-_]|everyone|company|org[-_]?wide|news|town[-_]?hall|kudos|celebrations?|social|watercooler|off[-_]?topic)/i

export function isBroadChannel(name: string | null | undefined, isGeneral?: boolean): boolean {
  if (isGeneral) return true
  return BROAD_NAME.test((name ?? '').replace(/^#/, ''))
}
