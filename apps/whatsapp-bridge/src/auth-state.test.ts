import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clearAuthState } from './auth-state.js'

describe('clearAuthState', () => {
  it('removes files and subfolders but keeps the directory itself', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ak-auth-'))
    writeFileSync(join(dir, 'creds.json'), '{}')
    mkdirSync(join(dir, 'sub'))
    writeFileSync(join(dir, 'sub', 'k.json'), '{}')
    clearAuthState(dir)
    expect(existsSync(dir)).toBe(true)
    expect(readdirSync(dir)).toEqual([])
  })

  it('creates the directory when it does not exist', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'ak-auth-')), 'missing')
    clearAuthState(dir)
    expect(existsSync(dir)).toBe(true)
  })
})
