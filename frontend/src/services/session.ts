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

/**
 * Where a link pointed when the lock screen stepped in on a cold start, opened
 * once after unlocking. Only screens that show a form to review: nothing here
 * signs or sends by itself. Memory only, like the lock state.
 */
const RETURN_ROUTES = ['/send', '/receive', '/pay-qrph', '/swap', '/transactions']
let returnTo: { pathname: string; params: Record<string, string | string[]> } | null = null

export function rememberRoute(pathname: string, params: Record<string, string | string[] | undefined>): void {
  if (!RETURN_ROUTES.includes(pathname)) return
  returnTo = { pathname, params: Object.fromEntries(Object.entries(params).filter((e): e is [string, string | string[]] => e[1] !== undefined)) }
}

/** The remembered link, once, and only when unlocked. */
export function takeRememberedRoute() {
  if (!unlocked) return null
  const r = returnTo
  returnTo = null
  return r
}

/** Screens that are safe, or needed, before the wallet is unlocked. */
export function isOpenRoute(path: string): boolean {
  return path === '/' || path === '/lock' || path.startsWith('/onboarding') || path === '/create-password'
    || path === '/setup-profile' || path === '/import-wallet' || path.startsWith('/seed-')
}
