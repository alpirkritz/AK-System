/**
 * Browser recordings (MediaRecorder → webm/ogg) are written as a live stream: no duration and no
 * seek index (`ffprobe` prints `duration=N/A`). A browser cannot jump to a timestamp in such a file
 * — it estimates from the byte rate, so "play this sample" lands in a different part of the
 * conversation even though the quoted start/end are right. A lossless remux (`-c copy`) rewrites the
 * container with the duration and cues; the player is served that copy.
 *
 * Spec: docs/specs/voice-sample-seek-fix.md
 */
import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Containers MediaRecorder produces without a seek index. Other formats (m4a, mp3, wav) already seek. */
export function needsSeekableRemux(mimeType: string): boolean {
  const m = mimeType.split(';')[0]!.trim().toLowerCase()
  return m === 'audio/webm' || m === 'video/webm' || m === 'audio/ogg'
}

const inflight = new Map<string, Promise<string>>()

/**
 * Path of a seekable copy of `audioPath` (created once, next to the original, never replacing it).
 * Falls back to the original when ffmpeg is missing or fails, so playback never gets worse.
 */
export function ensureSeekableAudio(audioPath: string, mimeType: string): Promise<string> {
  if (!needsSeekableRemux(mimeType)) return Promise.resolve(audioPath)
  const out = `${audioPath}.seekable.${mimeType.includes('ogg') ? 'ogg' : 'webm'}`
  const cached = inflight.get(out)
  if (cached) return cached
  const job = (async () => {
    try {
      const src = fs.statSync(audioPath)
      const dst = fs.existsSync(out) ? fs.statSync(out) : null
      if (dst && dst.size > 0 && dst.mtimeMs >= src.mtimeMs) return out
      const tmp = `${out}.${process.pid}.tmp`
      await execFileAsync('ffmpeg', ['-v', 'error', '-y', '-i', audioPath, '-c', 'copy', '-f', mimeType.includes('ogg') ? 'ogg' : 'webm', tmp])
      fs.renameSync(tmp, out)
      return out
    } catch (err) {
      console.warn('[voice] seekable remux failed, serving the original:', err instanceof Error ? err.message : err)
      return audioPath
    } finally {
      inflight.delete(out)
    }
  })()
  inflight.set(out, job)
  return job
}
