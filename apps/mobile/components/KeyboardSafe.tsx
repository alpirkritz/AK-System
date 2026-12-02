import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  Keyboard,
  Platform,
  ScrollView,
  TextInput,
  View,
  type KeyboardEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native'
import { keyboardLiftPx, revealScrollOffset } from '../lib/composer-keyboard'

type Measurable = {
  measureInWindow?: (cb: (x: number, y: number, width: number, height: number) => void) => void
  measureLayout?: (
    relativeTo: unknown,
    onSuccess: (x: number, y: number, width: number, height: number) => void,
    onFail?: () => void,
  ) => void
}

type KeyboardScrollable = Measurable & {
  scrollTo?: (options: { x?: number; y?: number; animated?: boolean }) => void
  getScrollResponder?: () => KeyboardScrollable | null | undefined
  getNativeScrollRef?: () => Measurable | null | undefined
  getInnerViewRef?: () => unknown
}

type Props = {
  children: ReactNode
  style?: StyleProp<ViewStyle>
  /**
   * Scroll view or list that contains the focused field. After the screen
   * shrinks, the focused field is brought above the keyboard.
   */
  scrollRef?: RefObject<ScrollView | null>
}

function keyboardTopFrom(event: KeyboardEvent): number {
  const top = event.endCoordinates?.screenY
  return typeof top === 'number' ? top : 0
}

/** Keyboard top in window coordinates, 0 while it is closed. */
let currentKeyboardTop = 0
/** Scroll containers that want to hear about a newly focused field. */
const focusListeners = new Set<() => void>()
let trackingKeyboard = false

function trackKeyboard() {
  if (trackingKeyboard) return
  trackingKeyboard = true
  const show = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow'
  const hide = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide'
  Keyboard.addListener(show, (event) => {
    currentKeyboardTop = keyboardTopFrom(event)
  })
  Keyboard.addListener(hide, () => {
    currentKeyboardTop = 0
  })
}

/**
 * Scrolls `scroll` so the focused field sits above the keyboard. Does nothing
 * when the field is already visible or is not inside this scroll view.
 */
export function scrollFocusedInputAboveKeyboard(scroll: unknown) {
  const target = scroll as KeyboardScrollable | null | undefined
  const responder = target?.getScrollResponder?.() ?? target
  const input = TextInput.State.currentlyFocusedInput?.() as Measurable | null | undefined
  if (!input?.measureInWindow || !input.measureLayout || !responder?.scrollTo) return
  const viewport = responder.getNativeScrollRef?.() ?? responder
  const content = responder.getInnerViewRef?.()
  if (!viewport?.measureInWindow || !content) return

  const keyboardTop = currentKeyboardTop || Keyboard.metrics()?.screenY || 0
  try {
    input.measureLayout(
      content,
      (_x, inputTopInContent, _w, inputHeight) => {
        input.measureInWindow?.((_ix, inputWindowTop) => {
          viewport.measureInWindow?.((_vx, viewportTop, _vw, viewportHeight) => {
            if (!viewportHeight) return
            const y = revealScrollOffset({
              inputTopInContent,
              inputWindowTop,
              inputHeight,
              viewportTop,
              viewportBottom: viewportTop + viewportHeight,
              keyboardTop,
            })
            if (y != null) responder.scrollTo?.({ x: 0, y, animated: true })
          })
        })
      },
      () => {},
    )
  } catch {
    // The field is not inside this scroll view.
  }
}

/**
 * Runs the scroll once the layout has settled, and once more a little later:
 * the keyboard lift is applied a frame or two after the keyboard event.
 */
function scheduleReveal(getScroll: () => unknown): () => void {
  const frame = requestAnimationFrame(() => scrollFocusedInputAboveKeyboard(getScroll()))
  const timer = setTimeout(() => scrollFocusedInputAboveKeyboard(getScroll()), 280)
  return () => {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
  }
}

/**
 * Keeps the focused field of a scroll view / list above the keyboard: when the
 * keyboard opens, and when focus moves to another field while it is open.
 */
export function useBringFocusedFieldIntoView(scrollRef: RefObject<unknown>) {
  useEffect(() => {
    trackKeyboard()
    let cancel: (() => void) | null = null
    const reveal = () => {
      cancel?.()
      cancel = scheduleReveal(() => scrollRef.current)
    }
    const eventName = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow'
    const sub = Keyboard.addListener(eventName, reveal)
    focusListeners.add(reveal)
    return () => {
      sub.remove()
      focusListeners.delete(reveal)
      cancel?.()
    }
  }, [scrollRef])
}

/** A field took focus somewhere below: let the registered scroll views react. */
function notifyFieldFocused() {
  if (!(currentKeyboardTop > 0)) return
  focusListeners.forEach((listener) => listener())
}

/**
 * Pads itself so its bottom sits on the keyboard top. Measures in window
 * coordinates, so a resized Android window adds nothing and a covered
 * window (edge-to-edge) still clears the focused field.
 */
export function KeyboardSafe({ children, style, scrollRef }: Props) {
  const viewRef = useRef<View>(null)
  const restingBottom = useRef(0)
  const [lift, setLift] = useState(0)

  const fallbackRef = useRef<ScrollView | null>(null)
  useBringFocusedFieldIntoView(scrollRef ?? fallbackRef)

  useEffect(() => {
    const onFrame = (event: KeyboardEvent) => {
      const keyboardTop = keyboardTopFrom(event)
      const apply = () => {
        viewRef.current?.measureInWindow((_x, y, _w, height) => {
          if (!height) return
          const bottom = y + height
          setLift((prev) => {
            // Capture the unpadded bottom once. Later frames reuse it so a
            // measurement taken before the padding paints cannot stack.
            if (prev <= 0) restingBottom.current = bottom
            const base = restingBottom.current || bottom
            return keyboardLiftPx(base, keyboardTop)
          })
        })
      }
      // Let Android apply adjustResize before we measure, so we don't pad twice.
      if (Platform.OS === 'android') requestAnimationFrame(apply)
      else apply()
    }

    const showEvent = Platform.OS === 'ios' ? 'keyboardWillChangeFrame' : 'keyboardDidShow'
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide'
    const shown = Keyboard.addListener(showEvent, onFrame)
    const hidden = Keyboard.addListener(hideEvent, () => {
      restingBottom.current = 0
      setLift(0)
    })
    return () => {
      shown.remove()
      hidden.remove()
    }
  }, [])

  useEffect(() => {
    if (lift <= 0 || !scrollRef) return
    return scheduleReveal(() => scrollRef.current)
  }, [lift, scrollRef])

  return (
    <View
      ref={viewRef}
      collapsable={false}
      onFocus={notifyFieldFocused}
      style={[styles.flex, style, lift > 0 ? { paddingBottom: lift } : null]}
    >
      {children}
    </View>
  )
}

const styles = {
  flex: { flex: 1 },
} as const
