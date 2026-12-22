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

/** How far setup got on this phone. */
export type WalletStage =
  /** No wallet, or a phrase that was never confirmed. */
  | 'none'
  /** A wallet without a password: setup was interrupted, or it predates passwords. */
  | 'unfinished'
  /** A wallet with a password: everything is behind the lock. */
  | 'complete'

/**
 * `password` is null when it could not be read. That counts as set, so a
 * failed read can only lock more, never open the setup screens over a wallet.
 */
export function walletStage(s: { onboarded: boolean; password: boolean | null; hasKeys?: boolean }): WalletStage {
  if (s.password === false) return s.onboarded ? 'unfinished' : 'none'
  return s.onboarded || s.hasKeys ? 'complete' : 'none'
}

/**
 * The path the guard judges. Route groups are dropped from a pathname, so Home
 * ("/(tabs)") and the splash ("/") both read "/": keep them apart, or a link
 * straight to Home would pass for the splash.
 */
export function guardedPath(pathname: string, segments: readonly string[]): string {
  return segments[0] === '(tabs)' ? `/(tabs)${pathname === '/' ? '' : pathname}` : pathname
}

const is = (path: string, ...routes: string[]) => routes.some((r) => path === r || path.startsWith(`${r}/`))

/**
 * Where a screen may not be shown, the screen to go to instead; null when it
 * may. Links can open any route at any time, so every route passes through
 * here, and one that isn't listed counts as part of the wallet.
 *
 *  - none: only the welcome, create and import screens.
 *  - unfinished: only the steps that finish setup. /lock sends such a wallet
 *    on to create its password.
 *  - complete and locked: only the lock (and the splash, which leads to it).
 *  - complete and unlocked: everything but first-time setup, which would set
 *    a new password without asking for the current one.
 */
export function routeRedirect(path: string, stage: WalletStage, isOpen: boolean): '/onboarding' | '/lock' | '/(tabs)' | null {
  if (path === '/') return null
  if (stage === 'none') return is(path, '/onboarding', '/seed-phrase', '/seed-verify', '/import-wallet') ? null : '/onboarding'
  if (stage === 'unfinished') return is(path, '/lock', '/setup-profile', '/create-password') ? null : '/lock'
  if (!isOpen) return is(path, '/lock') ? null : '/lock'
  return is(path, '/onboarding', '/seed-phrase', '/seed-verify', '/setup-profile') ? '/(tabs)' : null
}
