import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

process.env.BRIDGE_SECRET = process.env.BRIDGE_SECRET || 'test'

const dir = mkdtempSync(join(tmpdir(), 'ak-bridge-queue-'))
process.env.AUTH_STATE_PATH = join(dir, 'auth')
process.env.BRIDGE_CONFIG_PATH = join(dir, 'config')

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const dm = (id: string) => ({ id, jid: '972501234567@s.whatsapp.net', altJid: null, fromMe: false, text: `hi ${id}`, timestamp: 1 })
const grp = (id: string) => ({ id, sender: 's', senderName: 'S', text: `g ${id}`, timestamp: 1 })

async function freshModules() {
  vi.resetModules()
  const snap = await import('./queue-snapshot.js')
  const dmMod = await import('./dm-capture.js')
  const grpMod = await import('./group-buffer.js')
  return { snap, dmMod, grpMod }
}

describe('durable capture queues', () => {
  beforeEach(() => vi.resetModules())
  afterEach(() => vi.resetModules())

  it('does not write anything until snapshots are enabled', async () => {
    const { dmMod } = await freshModules()
    dmMod.enqueueDmMessage(dm('a'))
    await wait(700)
    expect(existsSync(join(dir, 'config', 'queue-dm.json'))).toBe(false)
  })

  it('restores undelivered 1:1 and group messages after a restart', async () => {
    const first = await freshModules()
    first.snap.enableQueueSnapshots()
    first.dmMod.enqueueDmMessage(dm('d1'))
    first.grpMod.enqueuePersistMessage('g@g.us', grp('m1'))
    await wait(700)

    const second = await freshModules()
    expect(second.dmMod.restoreDmQueue()).toBe(1)
    expect(second.grpMod.restorePersistQueues()).toBe(1)
    expect(second.dmMod.drainDmQueue().map((m) => m.id)).toEqual(['d1'])
    expect(second.grpMod.drainPersistQueues()).toEqual([{ groupJid: 'g@g.us', messages: [grp('m1')] }])
  })

  it('keeps drained-but-unacknowledged messages in the snapshot until the ack', async () => {
    const first = await freshModules()
    first.snap.enableQueueSnapshots()
    first.dmMod.enqueueDmMessage(dm('x1'))
    first.grpMod.enqueuePersistMessage('g@g.us', grp('y1'))
    first.dmMod.drainDmQueue()
    first.grpMod.drainPersistQueues()
    first.dmMod.enqueueDmMessage(dm('x2')) // schedules a snapshot while x1 is in flight
    await wait(700)

    const crashed = await freshModules()
    expect(crashed.dmMod.restoreDmQueue()).toBe(2)
    expect(crashed.grpMod.restorePersistQueues()).toBe(1)

    // After the ack only what is still waiting survives.
    first.dmMod.ackDmQueue()
    first.grpMod.ackPersistQueue('g@g.us')
    await wait(700)
    const clean = await freshModules()
    expect(clean.dmMod.restoreDmQueue()).toBe(1)
    expect(clean.grpMod.restorePersistQueues()).toBe(0)
  })

  it('reports queue depth including in-flight messages', async () => {
    const { dmMod, grpMod } = await freshModules()
    dmMod.enqueueDmMessage(dm('q1'))
    grpMod.enqueuePersistMessage('g@g.us', grp('q2'))
    dmMod.drainDmQueue()
    grpMod.drainPersistQueues()
    expect(dmMod.dmQueueDepth()).toBe(1)
    expect(grpMod.persistQueueDepth()).toBe(1)
    dmMod.ackDmQueue()
    grpMod.ackPersistQueue('g@g.us')
    expect(dmMod.dmQueueDepth()).toBe(0)
    expect(grpMod.persistQueueDepth()).toBe(0)
  })
})
