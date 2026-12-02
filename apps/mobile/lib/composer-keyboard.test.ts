import { describe, expect, it } from 'vitest'
import { keyboardLiftPx, revealScrollOffset } from './composer-keyboard'

describe('keyboardLiftPx', () => {
  it('is 0 when the keyboard is closed', () => {
    expect(keyboardLiftPx(800, 0)).toBe(0)
  })

  it('lifts by the overlap covering the resting view', () => {
    expect(keyboardLiftPx(800, 500)).toBe(300)
  })

  it('is 0 when the resting bottom is already above the keyboard', () => {
    expect(keyboardLiftPx(480, 500)).toBe(0)
  })

  it('uses the same resting bottom when the keyboard moves, so frames do not stack', () => {
    const resting = 800
    expect(keyboardLiftPx(resting, 600)).toBe(200)
    expect(keyboardLiftPx(resting, 500)).toBe(300)
    expect(keyboardLiftPx(resting, 700)).toBe(100)
  })
})

describe('revealScrollOffset', () => {
  // A sheet whose scroll view starts 180px down the window, keyboard top at 500.
  const base = { viewportTop: 180, viewportBottom: 500, keyboardTop: 500, inputHeight: 48 }

  it('is null when the field is already above the keyboard', () => {
    expect(
      revealScrollOffset({ ...base, inputTopInContent: 100, inputWindowTop: 280 }),
    ).toBeNull()
  })

  it('scrolls just enough to clear the keyboard, counting the header offset', () => {
    // Field bottom at 620 in the window, 120 under the keyboard, list not scrolled yet.
    const y = revealScrollOffset({ ...base, inputTopInContent: 392, inputWindowTop: 572 })
    expect(y).toBe(136) // 120 hidden + 16 margin
  })

  it('adds to the offset the list already has', () => {
    // Content already scrolled by 200: content top 592 shows at window 572.
    const y = revealScrollOffset({ ...base, inputTopInContent: 592, inputWindowTop: 572 })
    expect(y).toBe(336)
  })

  it('uses the viewport bottom when it ends above the keyboard', () => {
    const y = revealScrollOffset({
      ...base,
      viewportBottom: 440,
      inputTopInContent: 240,
      inputWindowTop: 420,
    })
    expect(y).toBe(44) // 420 + 48 + 16 - 440
  })

  it('keeps the first line of a tall field on screen', () => {
    const y = revealScrollOffset({
      ...base,
      inputHeight: 400,
      inputTopInContent: 120,
      inputWindowTop: 300,
    })
    expect(y).toBe(104) // capped at top - viewportTop - margin
  })

  it('still works with the keyboard closed (keyboardTop 0)', () => {
    expect(
      revealScrollOffset({ ...base, keyboardTop: 0, inputTopInContent: 100, inputWindowTop: 280 }),
    ).toBeNull()
  })
})
