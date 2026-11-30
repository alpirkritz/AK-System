/**
 * Whether a stored email thread is something to answer.
 *
 * Deterministic rules run first. Anything left over is one Gemini label
 * (`needs_reply` | `fyi` | `chatter`). A missing key returns null and the thread stays
 * unlabelled; a failed call throws, because "could not check" must not read as "nothing owed".
 */
import { GoogleGenerativeAI } from '@google/generative-ai'

export type ReplyNeed = 'needs_reply' | 'fyi' | 'chatter'

/** Same automated-sender pattern as calendar participant filtering. */
const BOT_FROM = /meetingbot|teams@teams\.|noreply|no-reply|calendar\.google|zoom\.us|resource\.calendar/i
const FYI_TEXT = /fyi|לידיעה|לעיונך|לעיון|newsletter|unsubscribe/i
export const ASK_TEXT = /[?？]|תוכל|אפשר|אשמח|\bplease\b/i

const LABELS = new Set<ReplyNeed>(['needs_reply', 'fyi', 'chatter'])

/**
 * Calendar traffic: an acceptance, a decline or an invitation is never a question to answer.
 * Gmail and Outlook, English and Hebrew.
 */
const CALENDAR_SUBJECT = /^\s*(accepted|declined|tentative|tentatively accepted|canceled|cancelled|invitation|updated invitation|הזמנה|הזמנה מעודכנת|התקבל|התקבלה|נדחה|נדחתה|בוטל|בוטלה|ארעי)\s*:/i
/** More recipients than this is a broadcast, unless it was addressed to the owner alone. */
export const BROADCAST_RECIPIENTS = 5

/** Lower-cased address out of a `Name <a@b>` header. Null when there is none. */
export function senderEmail(header: string | null | undefined): string | null {
  const match = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(header ?? '')
  return match ? match[0].toLowerCase() : null
}

function addresses(header: string | null | undefined): string[] {
  return ((header ?? '').match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? []).map((a) => a.toLowerCase())
}

/** To + Cc count as stored by the sync; for rows synced before the column existed, the addresses in `to`. */
export function recipientCountOf(to: string | null | undefined, stored: number | null | undefined): number {
  return stored ?? addresses(to).length
}

export function deterministicReplyNeed(input: {
  from: string
  subject: string
  snippet: string | null
  commitmentLinked: boolean
  to?: string | null
  recipientCount?: number | null
  ownerEmails?: Set<string>
}): ReplyNeed | null {
  const text = `${input.subject}\n${input.snippet ?? ''}`
  if (BOT_FROM.test(input.from) || FYI_TEXT.test(text) || CALENDAR_SUBJECT.test(input.subject)) return 'fyi'
  if ((input.recipientCount ?? 0) > BROADCAST_RECIPIENTS) {
    const to = addresses(input.to)
    const onlyOwner = to.length === 1 && !!input.ownerEmails?.has(to[0])
    if (!onlyOwner) return 'fyi'
  }
  if (input.commitmentLinked || ASK_TEXT.test(text)) return 'needs_reply'
  return null
}

/**
 * Classify an ambiguous subject+snippet. Null means the model had no usable answer (or there
 * is no key). A failed call throws, so the caller reports "unknown" instead of "nothing owed".
 */
export async function classifyAmbiguousReplyNeed(
  subject: string,
  snippet: string | null,
): Promise<ReplyNeed | null> {
  const key = process.env.GEMINI_API_KEY
  if (!key) return null
  const model = new GoogleGenerativeAI(key).getGenerativeModel({
    model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  })
  const result = await model.generateContent(
    `Classify this email as exactly one token: needs_reply, fyi, or chatter.\n` +
      `needs_reply = the sender asks the recipient to do or answer something.\n` +
      `fyi = informational, no reply expected.\n` +
      `chatter = social small talk with no ask.\n` +
      `Subject: ${subject}\nSnippet: ${snippet ?? ''}`,
  )
  const raw = result.response.text().trim().toLowerCase()
  const hit = [...LABELS].find((label) => raw.includes(label))
  return hit ?? null
}
