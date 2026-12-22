import type { useRouter } from 'expo-router'

type Router = ReturnType<typeof useRouter>

/**
 * Go to a screen with nothing left underneath it, so Back can't return to a
 * finished setup step, a used lock screen or the wallet under the lock.
 */
export function resetTo(router: Pick<Router, 'canDismiss' | 'dismissAll' | 'dismissTo'>, href: '/(tabs)' | '/lock' | '/onboarding' | '/create-password'): void {
  if (router.canDismiss()) router.dismissAll()
  // Keeps the screen when it is already the one at the bottom, else replaces it.
  router.dismissTo(href)
}
