import { describe, expect, it } from 'vitest'
import { deterministicReplyNeed, recipientCountOf, senderEmail } from './email-reply-need'

describe('deterministicReplyNeed', () => {
  it('drops noreply and FYI before any ask', () => {
    expect(deterministicReplyNeed({
      from: 'News <noreply@vendor.com>', subject: 'Can you look?', snippet: null, commitmentLinked: false,
    })).toBe('fyi')
    expect(deterministicReplyNeed({
      from: 'Dana <dana@x.com>', subject: 'לידיעה', snippet: 'תוכל לאשר?', commitmentLinked: false,
    })).toBe('fyi')
    expect(deterministicReplyNeed({
      from: 'Dana <dana@x.com>', subject: 'weekly', snippet: 'unsubscribe here', commitmentLinked: true,
    })).toBe('fyi')
  })

  it('counts a question, an ask, or a linked commitment', () => {
    expect(deterministicReplyNeed({
      from: 'Dana <dana@x.com>', subject: 'Q3', snippet: 'אפשר לשלוח את הקובץ', commitmentLinked: false,
    })).toBe('needs_reply')
    expect(deterministicReplyNeed({
      from: 'Dana <dana@x.com>', subject: 'הצעה', snippet: 'מצורף', commitmentLinked: true,
    })).toBe('needs_reply')
  })

  it('leaves ordinary mail for the classifier', () => {
    expect(deterministicReplyNeed({
      from: 'Dana <dana@x.com>', subject: 'סופ"ש', snippet: 'נשמע טוב נדבר', commitmentLinked: false,
    })).toBeNull()
  })

  it('treats calendar traffic as FYI, in English and Hebrew', () => {
    for (const subject of ['Accepted: Weekly sync', 'Declined: 1:1', 'Tentative: Review', 'Canceled: Demo', 'Invitation: Planning @ Mon', 'Updated invitation: Planning', 'הזמנה: סטטוס שבועי', 'התקבל: סטטוס שבועי', 'בוטל: פגישה']) {
      expect(deterministicReplyNeed({ from: 'Dana <dana@x.com>', subject, snippet: 'אפשר לאשר?', commitmentLinked: false })).toBe('fyi')
    }
    // A subject that merely mentions the word is ordinary mail.
    expect(deterministicReplyNeed({ from: 'Dana <dana@x.com>', subject: 'The invitation: can you check?', snippet: null, commitmentLinked: false })).toBe('needs_reply')
  })

  it('treats a mail to more than five recipients as a broadcast, unless it was addressed to the owner alone', () => {
    const owner = new Set(['me@x.com'])
    const base = { from: 'Dana <dana@x.com>', subject: 'סטטוס', snippet: 'אפשר לעבור על זה?', commitmentLinked: false, ownerEmails: owner }
    expect(deterministicReplyNeed({ ...base, to: 'team@x.com, me@x.com', recipientCount: 12 })).toBe('fyi')
    expect(deterministicReplyNeed({ ...base, to: 'Me <me@x.com>', recipientCount: 12 })).toBe('needs_reply')
    expect(deterministicReplyNeed({ ...base, to: 'team@x.com, me@x.com', recipientCount: 5 })).toBe('needs_reply')
  })

  it('reads addresses out of headers', () => {
    expect(senderEmail('Dana Levi <Dana@X.com>')).toBe('dana@x.com')
    expect(senderEmail('no address here')).toBeNull()
    expect(recipientCountOf('a@x.com, B <b@x.com>', null)).toBe(2)
    expect(recipientCountOf('a@x.com', 9)).toBe(9)
  })
})
