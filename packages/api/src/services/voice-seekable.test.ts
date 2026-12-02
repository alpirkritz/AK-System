import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ensureSeekableAudio, needsSeekableRemux } from './voice-seekable'

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

const probe = (file: string) =>
  execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]).toString().trim()

describe('voice seekable audio', () => {
  it('only remuxes containers that MediaRecorder writes without an index', () => {
    expect(needsSeekableRemux('audio/webm;codecs=opus')).toBe(true)
    expect(needsSeekableRemux('audio/ogg')).toBe(true)
    expect(needsSeekableRemux('audio/mp4')).toBe(false)
    expect(needsSeekableRemux('audio/mpeg')).toBe(false)
  })

  it.skipIf(!hasFfmpeg())('adds a duration to a live-written webm and keeps the original', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seekable-'))
    const live = path.join(dir, 'live.webm')
    // `-live 1` writes a webm the way MediaRecorder does: no duration, no cues.
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:a', 'libopus', '-live', '1', '-cues_to_front', '0', live])
    const before = probe(live)
    const out = await ensureSeekableAudio(live, 'audio/webm')
    expect(out).not.toBe(live)
    expect(fs.existsSync(live)).toBe(true)
    expect(Number(probe(out))).toBeGreaterThan(5.5)
    expect(before === 'N/A' || Number(before) > 0).toBe(true)
    expect(await ensureSeekableAudio(live, 'audio/webm')).toBe(out)
  })

  it('serves the original when ffmpeg cannot read it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seekable-'))
    const junk = path.join(dir, 'junk.webm')
    fs.writeFileSync(junk, 'not audio')
    expect(await ensureSeekableAudio(junk, 'audio/webm')).toBe(junk)
  })
})
