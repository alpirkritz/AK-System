/**
 * Pixels to pad a view so its resting bottom edge meets the keyboard.
 *
 * `restingBottom` is the view's window bottom while it is not padded.
 * `keyboardTop` is the keyboard frame's `screenY`.
 *
 * Keep the resting bottom stable across keyboard frames. Re-measuring a view
 * that is already padded, then adding that overlap again, stacks the lift.
 */
export function keyboardLiftPx(restingBottom: number, keyboardTop: number): number {
  if (!(keyboardTop > 0) || !(restingBottom > 0)) return 0
  return Math.max(0, Math.round(restingBottom - keyboardTop))
}

export type RevealInput = {
  /** Focused field's top inside the scroll content. */
  inputTopInContent: number
  /** Focused field's top in window coordinates. */
  inputWindowTop: number
  inputHeight: number
  /** Scroll viewport top / bottom in window coordinates. */
  viewportTop: number
  viewportBottom: number
  /** Keyboard frame `screenY`; 0 when the keyboard is closed. */
  keyboardTop: number
  /** Breathing room kept between the field and the keyboard. */
  margin?: number
}

/**
 * Scroll offset that brings a focused field fully above the keyboard, or
 * `null` when it is already visible.
 *
 * Everything is measured in window coordinates, so a scroll view that starts
 * below a header or inside a sheet is handled. React Native's own
 * `scrollResponderScrollNativeHandleToKeyboard` assumes the scroll view starts
 * at the top of the screen and leaves the field under the keyboard by exactly
 * the header / sheet offset.
 */
export function revealScrollOffset({
  inputTopInContent,
  inputWindowTop,
  inputHeight,
  viewportTop,
  viewportBottom,
  keyboardTop,
  margin = 16,
}: RevealInput): number | null {
  const visibleBottom = keyboardTop > 0 ? Math.min(viewportBottom, keyboardTop) : viewportBottom
  if (!(visibleBottom > viewportTop)) return null
  let delta = inputWindowTop + inputHeight + margin - visibleBottom
  // A field taller than the visible area keeps its first line on screen.
  delta = Math.min(delta, inputWindowTop - viewportTop - margin)
  if (!(delta > 0.5)) return null
  const currentOffset = inputTopInContent - (inputWindowTop - viewportTop)
  return Math.max(0, Math.round(currentOffset + delta))
}
