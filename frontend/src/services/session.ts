/**
 * Whether the wallet was unlocked in this run of the app. Memory only: a cold
 * start (including one from a noirwallet:// link or a notification) begins
 * locked, so no screen that can sign is reachable before the password or
 * phone unlock.
 */
let unlocked = false

export const markUnlocked = () => { unlocked = true }
export const lockSession = () => { unlocked = false }
export const isUnlocked = () => unlocked

/** Screens that are safe, or needed, before the wallet is unlocked. */
export function isOpenRoute(path: string): boolean {
  return path === '/' || path === '/lock' || path.startsWith('/onboarding') || path === '/create-password'
    || path === '/setup-profile' || path === '/import-wallet' || path.startsWith('/seed-')
}
