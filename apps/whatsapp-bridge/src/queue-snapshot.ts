import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import pino from 'pino'
import { configFilePath } from './config-store.js'

const logger = pino({ level: process.env.LOG_LEVEL || 'info' })

/**
 * The capture queues (1:1 and watched-group messages waiting for the AK ingest) used to live in
 * memory only, so a restart or deploy dropped whatever had not been delivered yet. They are now
 * mirrored to the config volume. Snapshots are opt-in so unit tests never touch the disk.
 *
 * A queue is snapshotted when something is added, and again once AK acknowledged a delivery.
 * Draining for a flush does NOT snapshot: if the process dies mid-flush the file still holds those
 * messages and they are re-sent on start. AK dedupes on (chat, wa message id), so a replay is safe.
 */
let enabled = false

export function enableQueueSnapshots(): void {
  enabled = true
}

export function readQueueSnapshot<T>(name: string): T | null {
  try {
    const file = configFilePath(name)
    if (!existsSync(file)) return null
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch (err) {
    logger.error({ err, name }, 'Failed to read queue snapshot')
    return null
  }
}

/** Returns a function that schedules a (debounced, atomic) write of `getData()` to `name`. */
export function createSnapshotWriter(name: string, getData: () => unknown, delayMs = 500): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  return () => {
    if (!enabled || timer) return
    timer = setTimeout(() => {
      timer = null
      try {
        const file = configFilePath(name)
        mkdirSync(dirname(file), { recursive: true })
        const tmp = `${file}.tmp`
        writeFileSync(tmp, JSON.stringify(getData()), 'utf8')
        renameSync(tmp, file)
      } catch (err) {
        logger.error({ err, name }, 'Failed to write queue snapshot')
      }
    }, delayMs)
    if (typeof timer.unref === 'function') timer.unref()
  }
}
