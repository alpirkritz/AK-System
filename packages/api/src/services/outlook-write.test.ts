import { describe, it, expect, vi, afterEach } from 'vitest'
import { sendMail, replyMail, forwardMail, createEvent, updateEvent, respondInvite, cancelEvent } from './outlook-write'

let last: { url: string; init: RequestInit }
function mock(status = 202, body: unknown = null) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      last = { url: String(url), init }
      return { ok: status < 300, status, json: async () => body }
    }),
  )
}
const bodyOf = () => JSON.parse(last.init.body as string)
afterEach(() => vi.unstubAllGlobals())

describe('outlook-write', () => {
  it('sendMail posts to /me/sendmail with recipients and subject', async () => {
    mock(202)
    await sendMail('T', { to: [{ address: 'a@x.com' }], subject: 'Hi', content: '<p>hey</p>' })
    expect(last.init.method).toBe('POST')
    expect(last.url).toContain('/me/sendmail')
    const b = bodyOf()
    expect(b.Message.ToRecipients[0].EmailAddress.Address).toBe('a@x.com')
    expect(b.Message.Subject).toBe('Hi')
    expect(b.SaveToSentItems).toBe(true)
  })

  it('replyAll hits /replyall', async () => {
    mock(202)
    await replyMail('T', 'ID', { comment: 'ok', replyAll: true })
    expect(last.url).toContain('/messages/ID/replyall')
  })

  it('forwardMail includes recipients and comment', async () => {
    mock(202)
    await forwardMail('T', 'ID', { to: [{ address: 'c@x.com' }], comment: 'fyi' })
    expect(last.url).toContain('/messages/ID/forward')
    expect(bodyOf().ToRecipients[0].EmailAddress.Address).toBe('c@x.com')
  })

  it('createEvent posts in Israel tz and returns the created event', async () => {
    mock(201, { Id: 'e1' })
    const ev = await createEvent('T', {
      subject: 'Sync',
      start: '2026-12-01T10:00:00',
      end: '2026-12-01T10:30:00',
      attendees: [{ address: 'b@x.com' }],
    })
    expect(ev.Id).toBe('e1')
    const b = bodyOf()
    expect(b.Start.TimeZone).toBe('Israel Standard Time')
    expect(b.Attendees[0].EmailAddress.Address).toBe('b@x.com')
  })

  it('updateEvent PATCHes only provided fields', async () => {
    mock(200, { Id: 'e1' })
    await updateEvent('T', 'e1', { subject: 'New title' })
    expect(last.init.method).toBe('PATCH')
    const b = bodyOf()
    expect(b.Subject).toBe('New title')
    expect(b.Start).toBeUndefined()
  })

  it('respondInvite accept posts to /accept with SendResponse', async () => {
    mock(202)
    await respondInvite('T', 'ID', 'accept', { comment: 'yes' })
    expect(last.url).toContain('/events/ID/accept')
    expect(bodyOf().SendResponse).toBe(true)
  })

  it('cancelEvent posts to /cancel', async () => {
    mock(202)
    await cancelEvent('T', 'ID')
    expect(last.url).toContain('/events/ID/cancel')
  })
})
