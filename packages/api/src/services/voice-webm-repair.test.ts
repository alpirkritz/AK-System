import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { isHeaderlessWebm, repairHeaderlessWebm } from './voice-webm-repair'

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

describe.skipIf(!hasFfmpeg())('repairHeaderlessWebm', () => {
  it('rebuilds a webm whose first chunk is missing, borrowing a sibling recording header', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webm-repair-'))
    const good = path.join(dir, 'vr_good.webm')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:a', 'libopus', '-ar', '48000', '-ac', '1', '-cluster_time_limit', '1000', good])
    const bytes = fs.readFileSync(good)
    const broken = path.join(dir, 'vr_broken.webm')
    fs.writeFileSync(broken, bytes.subarray(Math.floor(bytes.length / 3)))
    expect(isHeaderlessWebm(broken)).toBe(true)

    expect(await repairHeaderlessWebm(broken, 'audio/webm;codecs=opus')).toBe(true)
    expect(isHeaderlessWebm(broken)).toBe(false)
    expect(fs.existsSync(`${broken}.orig`)).toBe(true)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('leaves healthy files and other formats alone', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webm-repair-'))
    const f = path.join(dir, 'a.m4a')
    fs.writeFileSync(f, Buffer.from('not webm'))
    expect(await repairHeaderlessWebm(f, 'audio/mp4')).toBe(false)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
