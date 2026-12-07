/**
 * Plumbing for scanning a chat for commitments right after its messages arrive, instead of
 * waiting for the 10-minute cron. Pure scheduling: what to scan and how to notify is injected,
 * so it is testable without a database or a clock.
 */
import { detectCommitmentsHeuristic, type DmPromptMessage } from './whatsapp-dm'

/** Runs one task at a time, in order. A failed task does not block the ones behind it. */
export function createSerialLock(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task)
    tail = run.catch(() => undefined)
    return run
  }
}

export interface DebouncedRunnerOptions {
  /** Quiet period after the last `schedule` for a key before it runs. */
  delayMs: number
  run: (key: string) => Promise<void>
  onError?: (key: string, err: unknown) => void
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

export interface DebouncedRunner {
  schedule(key: string): void
  /** Keys waiting for their quiet period or running. */
  pending(): number
}

/**
 * Per-key debounce. A burst of `schedule(k)` becomes one run, `delayMs` after the last call. A call
 * that arrives while `k` is running queues exactly one more run after it finishes, so nothing that
 * landed mid-scan is missed and two runs of one key never overlap.
 */
export function createDebouncedRunner(opts: DebouncedRunnerOptions): DebouncedRunner {
  const setTimer = opts.setTimer ?? ((fn, ms) => {
    const h = setTimeout(fn, ms)
    if (typeof h.unref === 'function') h.unref()
    return h
  })
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
  const timers = new Map<string, unknown>()
  const running = new Set<string>()
  const dirty = new Set<string>()

  async function fire(key: string): Promise<void> {
    timers.delete(key)
    running.add(key)
    try {
      await opts.run(key)
    } catch (err) {
      opts.onError?.(key, err)
    } finally {
      running.delete(key)
      if (dirty.delete(key)) arm(key)
    }
  }

  function arm(key: string): void {
    const existing = timers.get(key)
    if (existing !== undefined) clearTimer(existing)
    timers.set(key, setTimer(() => void fire(key), opts.delayMs))
  }

  return {
    schedule(key) {
      if (running.has(key)) {
        dirty.add(key)
        return
      }
      arm(key)
    },
    pending: () => new Set([...timers.keys(), ...running]).size,
  }
}

/**
 * Cheap gate for groups, which are far chattier than allowlisted 1:1 chats: only wake the
 * classifier when a new message reads like a promise or a request (the cron still scans the rest).
 */
export function messagesLookLikeCommitments(
  messages: { id: string; text: string; ts: number; fromMe?: boolean }[],
  keywords: string[] = [],
): boolean {
  const prompt: DmPromptMessage[] = messages.map((m) => ({ id: m.id, text: m.text, ts: m.ts, fromMe: !!m.fromMe }))
  if (detectCommitmentsHeuristic(prompt).length > 0) return true
  const words = keywords.map((k) => k.trim().toLowerCase()).filter(Boolean)
  if (words.length === 0) return false
  return messages.some((m) => {
    const t = m.text.toLowerCase()
    return words.some((w) => t.includes(w))
  })
}
