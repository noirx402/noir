/**
 * Wrong-password throttling. Anyone at an unlocked browser could otherwise
 * guess the wallet password as fast as PBKDF2 allows, through Unlock, Reveal
 * phrase, Export key or Change password. After FREE_TRIES wrong guesses each
 * further one waits longer, doubling up to an hour. The count is kept in
 * chrome.storage.local, so restarting the browser doesn't reset it.
 */

export interface Attempts { failures: number; lockedUntil: number }

export const FREE_TRIES = 5
const BASE_MS = 30_000
const MAX_MS = 60 * 60_000

export const NO_ATTEMPTS: Attempts = { failures: 0, lockedUntil: 0 }

/** How long to wait after this many consecutive wrong passwords. */
export function lockoutMs(failures: number): number {
  if (failures < FREE_TRIES) return 0
  return Math.min(BASE_MS * 2 ** (failures - FREE_TRIES), MAX_MS)
}

/** A sentence saying how long to wait, or null when a try is allowed now. */
export function waitMessage(a: Attempts | undefined, now: number): string | null {
  if (!a || a.lockedUntil <= now) return null
  const s = Math.ceil((a.lockedUntil - now) / 1000)
  const wait = s < 60 ? `${s} second${s === 1 ? '' : 's'}` : `${Math.ceil(s / 60)} minute${Math.ceil(s / 60) === 1 ? '' : 's'}`
  return `Too many wrong passwords. Try again in ${wait}.`
}

export function afterFailure(a: Attempts | undefined, now: number): Attempts {
  const failures = (a?.failures ?? 0) + 1
  const ms = lockoutMs(failures)
  return { failures, lockedUntil: ms ? now + ms : 0 }
}
