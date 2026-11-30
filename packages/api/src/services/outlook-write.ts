import { callOutlook } from './outlook-client'

/**
 * Outlook REST v2.0 write operations. These are only ever invoked from a
 * confirmed staged action (prepare/confirm) — never directly from model output.
 */

export interface Recipient {
  address: string
  name?: string
}

const ISRAEL = 'Israel Standard Time'

function recipient(r: Recipient) {
  return { EmailAddress: { Address: r.address, ...(r.name ? { Name: r.name } : {}) } }
}

function bodyOf(content: string, html = true) {
  return { ContentType: html ? 'HTML' : 'Text', Content: content }
}

export async function sendMail(
  token: string,
  p: { to: Recipient[]; subject: string; content: string; cc?: Recipient[]; html?: boolean },
): Promise<void> {
  await callOutlook(token, '/me/sendmail', {
    method: 'POST',
    body: JSON.stringify({
      Message: {
        Subject: p.subject,
        Body: bodyOf(p.content, p.html ?? true),
        ToRecipients: p.to.map(recipient),
        ...(p.cc?.length ? { CcRecipients: p.cc.map(recipient) } : {}),
      },
      SaveToSentItems: true,
    }),
  })
}

export async function replyMail(
  token: string,
  id: string,
  p: { comment: string; replyAll?: boolean },
): Promise<void> {
  const action = p.replyAll ? 'replyall' : 'reply'
  await callOutlook(token, `/me/messages/${encodeURIComponent(id)}/${action}`, {
    method: 'POST',
    body: JSON.stringify({ Comment: p.comment }),
  })
}

export async function forwardMail(
  token: string,
  id: string,
  p: { to: Recipient[]; comment?: string },
): Promise<void> {
  await callOutlook(token, `/me/messages/${encodeURIComponent(id)}/forward`, {
    method: 'POST',
    body: JSON.stringify({ ToRecipients: p.to.map(recipient), Comment: p.comment ?? '' }),
  })
}

export interface EventInput {
  subject: string
  start: string // local ISO, interpreted in timeZone
  end: string
  timeZone?: string
  attendees?: Recipient[]
  content?: string
  location?: string
}

function eventBody(p: EventInput) {
  const tz = p.timeZone ?? ISRAEL
  return {
    Subject: p.subject,
    Start: { DateTime: p.start, TimeZone: tz },
    End: { DateTime: p.end, TimeZone: tz },
    ...(p.content ? { Body: bodyOf(p.content) } : {}),
    ...(p.location ? { Location: { DisplayName: p.location } } : {}),
    ...(p.attendees?.length
      ? { Attendees: p.attendees.map((a) => ({ EmailAddress: recipient(a).EmailAddress, Type: 'Required' })) }
      : {}),
  }
}

export async function createEvent(token: string, p: EventInput): Promise<{ Id: string }> {
  return callOutlook(token, '/me/events', { method: 'POST', body: JSON.stringify(eventBody(p)) })
}

export async function updateEvent(
  token: string,
  id: string,
  patch: Partial<EventInput>,
): Promise<{ Id: string }> {
  const tz = patch.timeZone ?? ISRAEL
  const b: Record<string, unknown> = {}
  if (patch.subject) b.Subject = patch.subject
  if (patch.start) b.Start = { DateTime: patch.start, TimeZone: tz }
  if (patch.end) b.End = { DateTime: patch.end, TimeZone: tz }
  if (patch.location) b.Location = { DisplayName: patch.location }
  if (patch.content) b.Body = bodyOf(patch.content)
  return callOutlook(token, `/me/events/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(b),
  })
}

export async function cancelEvent(
  token: string,
  id: string,
  p: { comment?: string } = {},
): Promise<void> {
  await callOutlook(token, `/me/events/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ Comment: p.comment ?? '' }),
  })
}

export type InviteResponse = 'accept' | 'decline' | 'tentativelyAccept'

export async function respondInvite(
  token: string,
  id: string,
  response: InviteResponse,
  p: { comment?: string; sendResponse?: boolean } = {},
): Promise<void> {
  await callOutlook(token, `/me/events/${encodeURIComponent(id)}/${response}`, {
    method: 'POST',
    body: JSON.stringify({ Comment: p.comment ?? '', SendResponse: p.sendResponse ?? true }),
  })
}
