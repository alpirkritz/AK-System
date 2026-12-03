import { describe, expect, it, beforeEach } from 'vitest'

process.env.BRIDGE_SECRET = process.env.BRIDGE_SECRET || 'test'
process.env.AUTH_STATE_PATH = process.env.AUTH_STATE_PATH || '/tmp/ak-bridge-dm-test'

const { reloadDmConfig, resolveCapturedDm, phoneJidForLid, enqueueDmMessage, drainDmQueue, clearLearnedLids, noteLidPhoneFromStanza, resolveAllowlistLids } = await import('./dm-capture.js')

const PN = '972501234567@s.whatsapp.net'
const LID = '11122233344455@lid'
const SELF = '972500000000@s.whatsapp.net'
const isSelf = (jid: string) => jid.startsWith('972500000000')

describe('resolveCapturedDm', () => {
  beforeEach(() => {
    clearLearnedLids()
    reloadDmConfig([PN])
  })

  it('captures an allowlisted phone chat, including a device suffix', () => {
    expect(resolveCapturedDm('972501234567:3@s.whatsapp.net', [], isSelf)).toEqual({ jid: PN, altJid: null })
  })

  it('resolves an @lid chat to the phone JID through the contact store', () => {
    expect(phoneJidForLid(LID, [{ id: PN, lid: LID }])).toBe(PN)
    expect(resolveCapturedDm(LID, [{ id: PN, lid: LID }], isSelf)).toEqual({ jid: PN, altJid: LID })
  })

  it('resolves an @lid chat from the phone number on the stanza', () => {
    noteLidPhoneFromStanza({ from: LID, sender_pn: PN })
    expect(resolveCapturedDm(LID, [], isSelf)).toEqual({ jid: PN, altJid: LID })
  })

  it('pairs each lid with its own phone, not the other side of the stanza', () => {
    const other = '99988877766655@lid'
    noteLidPhoneFromStanza({
      from: LID,
      sender_pn: '972509999999@s.whatsapp.net',
      recipient: other,
      peer_recipient_pn: PN,
    })
    expect(resolveCapturedDm(LID, [], isSelf)).toBeNull()
    expect(resolveCapturedDm(other, [], isSelf)).toEqual({ jid: PN, altJid: other })
  })

  it('ignores chats that are not allowlisted, groups, and self-chat', () => {
    expect(resolveCapturedDm('972509999999@s.whatsapp.net', [], isSelf)).toBeNull()
    expect(resolveCapturedDm(LID, [], isSelf)).toBeNull()
    expect(resolveCapturedDm('123@g.us', [], isSelf)).toBeNull()
    reloadDmConfig([PN, SELF])
    expect(resolveCapturedDm(SELF, [], isSelf)).toBeNull()
  })

  it('captures nothing once the allowlist is empty', () => {
    reloadDmConfig([])
    expect(resolveCapturedDm(PN, [], isSelf)).toBeNull()
  })
})

describe('DM queue', () => {
  it('dedupes by message id until drained', () => {
    const m = { id: 'a', jid: PN, altJid: null, fromMe: false, text: 'hi', timestamp: 1 }
    enqueueDmMessage(m)
    enqueueDmMessage(m)
    expect(drainDmQueue()).toHaveLength(1)
    expect(drainDmQueue()).toHaveLength(0)
  })
})

describe('resolveAllowlistLids', () => {
  const PN2 = '972502222222@s.whatsapp.net'
  const LID2 = '55566677788899@lid'

  beforeEach(() => {
    clearLearnedLids()
    reloadDmConfig([PN, PN2])
  })

  it('learns the lid of each allowlisted phone so an attribute-less chat is captured', async () => {
    const lookup = async (jids: string[]) => jids.map((jid) => ({ jid, lid: jid === PN ? LID : null }))
    const out = await resolveAllowlistLids(lookup, { pauseMs: 0 })
    expect(out).toEqual({ asked: 2, learned: 1 })
    expect(resolveCapturedDm(LID, [], isSelf)).toEqual({ jid: PN, altJid: LID })
  })

  it('does not ask again for phones already answered, and batches the rest', async () => {
    const calls: string[][] = []
    const lookup = async (jids: string[]) => {
      calls.push(jids)
      return jids.map((jid) => ({ jid, lid: jid === PN2 ? LID2 : null }))
    }
    await resolveAllowlistLids(lookup, { batchSize: 1, pauseMs: 0 })
    expect(calls).toEqual([[PN], [PN2]])
    await resolveAllowlistLids(lookup, { batchSize: 1, pauseMs: 0 })
    expect(calls).toHaveLength(2)
  })

  it('stops on a lookup failure and retries those phones next time', async () => {
    let fail = true
    const lookup = async (jids: string[]) => {
      if (fail) throw new Error('rate limited')
      return jids.map((jid) => ({ jid, lid: LID }))
    }
    expect(await resolveAllowlistLids(lookup, { pauseMs: 0 })).toEqual({ asked: 0, learned: 0 })
    fail = false
    expect((await resolveAllowlistLids(lookup, { pauseMs: 0 })).asked).toBe(2)
  })
})
