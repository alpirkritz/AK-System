/**
 * Safety net for digest-style agent output (Slack / WhatsApp / email summaries).
 *
 * The model is told to put every item on its own line, but it sometimes returns
 * one wall of text where each item only starts with an emoji ("… . 🚀 …  📅 …").
 * On WhatsApp and in the app that reads as a single unbroken paragraph. This
 * splits such a paragraph before each emoji that opens a new sentence, and leaves
 * anything already line-structured (or too short to be a digest) untouched.
 */

const EMOJI = '\\p{Extended_Pictographic}'
// A new item starts at an emoji that follows sentence punctuation + space, e.g. ". 🚀".
const ITEM_BOUNDARY = new RegExp(`(?<=[.!?…:״"')\\]])\\s+(?=${EMOJI})`, 'gu')
const ITEM_START_COUNT = new RegExp(`(?:^|[.!?…:״"')\\]])\\s*${EMOJI}`, 'gu')

const MIN_LENGTH = 240
const MIN_ITEMS = 3

export function splitRunOnDigest(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (line.length < MIN_LENGTH) return line
      const items = line.match(ITEM_START_COUNT)?.length ?? 0
      if (items < MIN_ITEMS) return line
      return line.replace(ITEM_BOUNDARY, '\n')
    })
    .join('\n')
}

/** Prompt block shared by every agent: how a summary must be laid out. */
export const DIGEST_LAYOUT_PROMPT = [
  '## Summary layout (Slack / WhatsApp / email digests)',
  'Open with one title line (emoji + name + day), then a blank line.',
  'Group by source (a Slack channel, a WhatsApp group, a sender): a bold source name on its own line, then 1-3 short bullets, each starting with "• " on its own line. One idea per bullet, one line each where possible.',
  'Put a blank line between groups. Never write a group as one long paragraph, and never chain several items in a single line.',
  'Names and decisions first, detail after. Skip empty sources. End with a short "מה דורש ממך" line only if something needs the owner.',
].join('\n')
