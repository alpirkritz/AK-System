import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Empty the auth-state directory without removing the directory itself.
 * In Docker it is a volume mount point, and `rmSync(dir)` fails there with
 * `EBUSY: resource busy or locked, rmdir '/data/auth'` — which made re-pairing
 * after a 401 impossible (2026-12-02).
 */
export function clearAuthState(dir: string): void {
  mkdirSync(dir, { recursive: true })
  for (const name of readdirSync(dir)) {
    rmSync(join(dir, name), { recursive: true, force: true })
  }
}
