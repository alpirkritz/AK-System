import { describe, expect, it } from 'vitest'
import { createDebouncedRunner, createSerialLock, messagesLookLikeCommitments } from './live-scan'

/** A hand-driven clock so debounce timing is exact. */
function fakeClock() {
  let now = 0
  let nextId = 1
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    setTimer: (fn: () => void, ms: number) => {
      const id = nextId++
      timers.set(id, { at: now + ms, fn })
      return id
    },
    clearTimer: (h: unknown) => void timers.delete(h as number),
    async advance(ms: number) {
      now += ms
      for (const [id, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(id)
          t.fn()
        }
      }
      await new Promise((r) => setImmediate(r))
    },
  }
}

describe('createDebouncedRunner', () => {
  it('turns a burst into one run, a quiet period after the last message', async () => {
    const clock = fakeClock()
    const runs: string[] = []
    const r = createDebouncedRunner({ delayMs: 20_000, run: async (k) => void runs.push(k), ...clock })
    r.schedule('a')
    await clock.advance(10_000)
    r.schedule('a') // restarts the quiet period
    await clock.advance(15_000)
    expect(runs).toEqual([])
    await clock.advance(5_000)
    expect(runs).toEqual(['a'])
  })

  it('keeps keys independent', async () => {
    const clock = fakeClock()
    const runs: string[] = []
    const r = createDebouncedRunner({ delayMs: 100, run: async (k) => void runs.push(k), ...clock })
    r.schedule('a')
    r.schedule('b')
    await clock.advance(100)
    expect(runs.sort()).toEqual(['a', 'b'])
  })

  it('never overlaps runs of one key and reruns once for messages that landed mid-scan', async () => {
    const clock = fakeClock()
    let release: () => void = () => {}
    let active = 0
    let maxActive = 0
    let runs = 0
    const r = createDebouncedRunner({
      delayMs: 100,
      ...clock,
      run: async () => {
        runs++
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise<void>((res) => (release = res))
        active--
      },
    })
    r.schedule('a')
    await clock.advance(100)
    expect(runs).toBe(1)
    r.schedule('a')
    r.schedule('a') // mid-scan: collapses into one follow-up
    await clock.advance(500)
    expect(runs).toBe(1)
    release()
    await clock.advance(0)
    await clock.advance(100)
    expect(runs).toBe(2)
    release()
    await clock.advance(0)
    expect(maxActive).toBe(1)
    expect(r.pending()).toBe(0)
  })

  it('reports a failed run and keeps working', async () => {
    const clock = fakeClock()
    const errors: string[] = []
    let n = 0
    const r = createDebouncedRunner({
      delayMs: 10,
      ...clock,
      run: async () => {
        if (++n === 1) throw new Error('boom')
      },
      onError: (k) => void errors.push(k),
    })
    r.schedule('a')
    await clock.advance(10)
    r.schedule('a')
    await clock.advance(10)
    expect(errors).toEqual(['a'])
    expect(n).toBe(2)
  })
})

describe('createSerialLock', () => {
  it('runs tasks one at a time in order, even after a failure', async () => {
    const lock = createSerialLock()
    const order: string[] = []
    const slow = lock(async () => {
      await new Promise((r) => setTimeout(r, 20))
      order.push('slow')
    })
    const failing = lock(async () => {
      order.push('failing')
      throw new Error('x')
    })
    const last = lock(async () => void order.push('last'))
    await expect(failing).rejects.toThrow('x')
    await Promise.all([slow, last])
    expect(order).toEqual(['slow', 'failing', 'last'])
  })
})

describe('messagesLookLikeCommitments', () => {
  const m = (text: string) => ({ id: text, text, ts: Date.now() })
  it('wakes on a promise or a request', () => {
    expect(messagesLookLikeCommitments([m('אשלח לך מחר את המצגת')])).toBe(true)
    expect(messagesLookLikeCommitments([m('תשלח לי את החשבונית')])).toBe(true)
  })
  it('stays asleep on chatter', () => {
    expect(messagesLookLikeCommitments([m('😂😂'), m('הגעתי הביתה')])).toBe(false)
  })
  it('wakes on a group keyword', () => {
    expect(messagesLookLikeCommitments([m('עדכון לגבי הלקוח')], ['לקוח'])).toBe(true)
    expect(messagesLookLikeCommitments([m('עדכון לגבי הלקוח')], ['חשבונית'])).toBe(false)
  })
})
