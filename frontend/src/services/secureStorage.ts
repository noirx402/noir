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

/**
 * iOS Keychain items are written "when unlocked, this device only": they are
 * readable only while the phone is unlocked and are never restored to another
 * phone from a backup. Android ignores this option (Keystore keys are already
 * bound to the device).
 */
const NATIVE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
}

/** Marks a secret already moved to device-only access (see migrateToDeviceOnly). */
const MIGRATED_PREFIX = 'kc.device-only.'
const migrating = new Map<string, Promise<void>>()

/**
 * Writing over an existing Keychain item changes its value but keeps its old
 * accessibility, so a secret saved by an older build stays backup-restorable.
 * Rewrite it once: delete, add with device-only access, read it back. If any
 * step fails, put the original back so the wallet is never lost.
 */
async function migrateToDeviceOnly(key: string, value: string): Promise<void> {
  if (Platform.OS !== 'ios' || !isSecretKey(key)) return
  const marker = MIGRATED_PREFIX + key
  if (await SecureStore.getItemAsync(marker)) return
  try {
    await SecureStore.deleteItemAsync(key)
    await SecureStore.setItemAsync(key, value, NATIVE_OPTIONS)
    if ((await SecureStore.getItemAsync(key)) !== value) throw new Error('read-back mismatch')
    await SecureStore.setItemAsync(marker, '1', NATIVE_OPTIONS)
  } catch {
    try {
      if ((await SecureStore.getItemAsync(key)) !== value) await SecureStore.setItemAsync(key, value)
    } catch {
      // Nothing more to try; the next read attempts the move again.
    }
  }
}

/**
 * Keys whose values must never reach browser storage: anything that can move
 * funds (wallet keys, agent secrets), forge a card tap (NTAG 424 SDM keys) or
 * be brute-forced offline (the wallet password hash).
 */
export function isSecretKey(key: string): boolean {
  return key === 'wallet_keys' || key === 'x402.agent.secret' || /^x402\.agent\.\d+\.secret$/.test(key)
    // Inactive accounts' keys and their cards' agent secrets (services/accounts.ts).
    || /^wallet_(keys|cards)\.G[A-Z2-7]{55}$/.test(key)
    // NTAG 424 DNA SUN keys per card (services/paymentRelay.ts).
    || /^x402\.sun\.[0-9a-f]+$/i.test(key)
    // Wallet password hash (services/appPassword.ts).
    || key === 'app_password_hash'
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
  const value = await SecureStore.getItemAsync(key)
  if (value !== null && Platform.OS === 'ios' && isSecretKey(key)) {
    if (!migrating.has(key)) {
      migrating.set(key, migrateToDeviceOnly(key, value).finally(() => migrating.delete(key)))
    }
    await migrating.get(key)
  }
  return value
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
  await SecureStore.setItemAsync(key, value, NATIVE_OPTIONS)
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
  if (isSecretKey(key)) await SecureStore.deleteItemAsync(MIGRATED_PREFIX + key).catch(() => {})
}
