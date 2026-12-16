/**
 * A browser recording that reached the server without its first chunk starts in the middle of a
 * WebM stream: no EBML header, so ffmpeg fails with "EBML header parsing failed" and the whole
 * recording is lost. MediaRecorder's header (EBML + Segment + Info + Tracks) is identical for every
 * recording of the same browser/codec, so a headerless file can be repaired by borrowing the header
 * of another stored recording and dropping the partial cluster the file starts in.
 *
 * Spec: docs/specs/voice-headerless-webm-repair.md
 */
import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const EBML_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3])
const CLUSTER_ID = Buffer.from([0x1f, 0x43, 0xb6, 0x75])
/** A header is a few hundred bytes; anything much larger means we mis-parsed. */
const MAX_HEADER_BYTES = 64 * 1024
const SCAN_BYTES = 16 * 1024 * 1024

function readHead(file: string, bytes: number): Buffer {
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(bytes)
    const n = fs.readSync(fd, buf, 0, bytes, 0)
    return buf.subarray(0, n)
  } finally {
    fs.closeSync(fd)
  }
}

export function isHeaderlessWebm(file: string): boolean {
  const head = readHead(file, 4)
  return head.length >= 4 && !head.subarray(0, 4).equals(EBML_MAGIC)
}

/** Header bytes (everything before the first Cluster) of the newest healthy webm next to `file`. */
function findTemplateHeader(file: string): Buffer | null {
  const dir = path.dirname(file)
  const candidates = fs
    .readdirSync(dir)
    .filter((n) => n.endsWith('.webm') && !n.includes('.seekable.') && !n.includes('.orig') && path.join(dir, n) !== file)
    .map((n) => ({ p: path.join(dir, n), m: fs.statSync(path.join(dir, n)).mtimeMs }))
    .sort((a, b) => b.m - a.m)
  for (const { p } of candidates) {
    const head = readHead(p, MAX_HEADER_BYTES * 2)
    if (!head.subarray(0, 4).equals(EBML_MAGIC)) continue
    const cluster = head.indexOf(CLUSTER_ID)
    if (cluster > 0 && cluster <= MAX_HEADER_BYTES) return head.subarray(0, cluster)
  }
  return null
}

async function decodes(file: string): Promise<boolean> {
  try {
    // `-v fatal`: a headerless-then-repaired file has non-monotonic timestamps that make `-v error`
    // print thousands of warning lines — enough to overflow execFile's stderr buffer and fail the check.
    await execFileAsync('ffmpeg', ['-v', 'fatal', '-i', file, '-f', 'null', '-'], { maxBuffer: 16 * 1024 * 1024 })
    return true
  } catch (err) {
    console.warn('[voice] repaired webm did not decode:', err instanceof Error ? err.message.slice(0, 300) : err)
    return false
  }
}

/**
 * Repairs `audioPath` in place when it is a headerless webm (the untouched original is kept as
 * `<audioPath>.orig`). Returns true when a repair was made; false when nothing was needed or it
 * could not be done — callers then continue with the file as it is.
 */
export async function repairHeaderlessWebm(audioPath: string, mimeType: string): Promise<boolean> {
  try {
    const m = mimeType.split(';')[0]!.trim().toLowerCase()
    if (m !== 'audio/webm' && m !== 'video/webm') return false
    if (!fs.existsSync(audioPath) || !isHeaderlessWebm(audioPath)) return false

    const body = fs.readFileSync(audioPath)
    const firstCluster = body.subarray(0, Math.min(body.length, SCAN_BYTES)).indexOf(CLUSTER_ID)
    if (firstCluster < 0) {
      console.warn('[voice] headerless webm has no cluster to resume from')
      return false
    }
    const header = findTemplateHeader(audioPath)
    if (!header) {
      console.warn('[voice] headerless webm: no healthy recording to borrow a header from')
      return false
    }

    const tmp = `${audioPath}.${process.pid}.repair`
    fs.writeFileSync(tmp, Buffer.concat([header, body.subarray(firstCluster)]))
    if (!(await decodes(tmp))) {
      fs.rmSync(tmp, { force: true })
      return false
    }
    const orig = `${audioPath}.orig`
    if (!fs.existsSync(orig)) fs.copyFileSync(audioPath, orig)
    fs.renameSync(tmp, audioPath)
    console.warn(`[voice] repaired headerless webm ${path.basename(audioPath)} (dropped ${firstCluster} leading bytes)`)
    return true
  } catch (err) {
    console.warn('[voice] headerless webm repair failed:', err instanceof Error ? err.message : err)
    return false
  }
}
