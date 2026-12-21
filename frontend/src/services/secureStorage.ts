/**
 * Platform-aware secure key-value storage.
 *
 * Native (iOS/Android): backed by expo-secure-store (Keychain / Keystore).
 * Web: expo-secure-store has no working implementation. Web is a UI preview
 * only, so non-secret state falls back to the browser's localStorage, but
 * wallet and agent secrets are never written there: they live in memory for
 * the session and are gone on reload. Any secret an older build left in
 * localStorage is deleted when this module loads.
 */
import { Platform } from 'react-native'
import * as SecureStore from 'expo-secure-store'

const isWeb = Platform.OS === 'web'

/** Keys whose values can move funds: the wallet keys (mnemonic + secrets) and agent secrets. */
export function isSecretKey(key: string): boolean {
  return key === 'wallet_keys' || key === 'x402.agent.secret' || /^x402\.agent\.\d+\.secret$/.test(key)
}

const webSecrets = new Map<string, string>()

function purgeWebSecrets(): void {
  try {
    const ls = globalThis.localStorage
    if (!ls) return
    const stale: string[] = []
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i)
      if (k && isSecretKey(k)) stale.push(k)
    }
    stale.forEach((k) => ls.removeItem(k))
  } catch {
    // Storage unavailable: nothing to purge.
  }
}

if (isWeb) purgeWebSecrets()

export async function secureGetItem(key: string): Promise<string | null> {
  if (isWeb) {
    if (isSecretKey(key)) return webSecrets.get(key) ?? null
    try {
      return globalThis.localStorage?.getItem(key) ?? null
    } catch {
      return null
    }
  }
  return SecureStore.getItemAsync(key)
}

export async function secureSetItem(key: string, value: string): Promise<void> {
  if (isWeb) {
    if (isSecretKey(key)) {
      webSecrets.set(key, value)
      return
    }
    try {
      globalThis.localStorage?.setItem(key, value)
    } catch {
      // Storage may be unavailable (private mode / quota); ignore on web preview.
    }
    return
  }
  await SecureStore.setItemAsync(key, value)
}

export async function secureDeleteItem(key: string): Promise<void> {
  if (isWeb) {
    webSecrets.delete(key)
    try {
      globalThis.localStorage?.removeItem(key)
    } catch {
      // ignore on web preview
    }
    return
  }
  await SecureStore.deleteItemAsync(key)
}
