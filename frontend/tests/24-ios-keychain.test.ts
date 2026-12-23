/**
 * iOS Keychain storage (Sprint 2, Week 2). Wallet and agent secrets must be
 * stored "when unlocked, this device only": readable only while the phone is
 * unlocked and never restored to another phone from a backup. Secrets saved by
 * an older build are moved to that access level once, without ever being lost.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const DEVICE_ONLY = 'WHEN_UNLOCKED_THIS_DEVICE_ONLY'

/** In-memory Keychain that remembers each item's accessibility. */
function fakeKeychain() {
  const items = new Map<string, { value: string; access: string }>()
  let failNextSet = false
  return {
    items,
    failNextSet: () => { failNextSet = true },
    module: {
      WHEN_UNLOCKED_THIS_DEVICE_ONLY: DEVICE_ONLY,
      getItemAsync: vi.fn(async (k: string) => items.get(k)?.value ?? null),
      // Like expo-secure-store: overwriting keeps the existing item's accessibility.
      setItemAsync: vi.fn(async (k: string, v: string, o?: { keychainAccessible?: string }) => {
        if (failNextSet) { failNextSet = false; throw new Error('errSecInteractionNotAllowed') }
        const prev = items.get(k)
        items.set(k, { value: v, access: prev ? prev.access : (o?.keychainAccessible ?? 'WHEN_UNLOCKED') })
      }),
      deleteItemAsync: vi.fn(async (k: string) => { items.delete(k) }),
    },
  }
}

async function load(os: 'ios' | 'android', kc: ReturnType<typeof fakeKeychain>) {
  vi.resetModules()
  vi.doMock('react-native', () => ({ Platform: { OS: os, select: (o: any) => o[os] ?? o.default } }))
  vi.doMock('expo-secure-store', () => kc.module)
  return import('@/services/secureStorage')
}

describe('secure storage on iOS', () => {
  let kc: ReturnType<typeof fakeKeychain>
  beforeEach(() => { kc = fakeKeychain() })
  afterEach(() => {
    vi.doUnmock('react-native')
    vi.doUnmock('expo-secure-store')
    vi.resetModules()
  })

  it('writes new items as when-unlocked, this-device-only', async () => {
    const s = await load('ios', kc)
    await s.secureSetItem('wallet_keys', '{"mnemonic":"new"}')
    expect(kc.items.get('wallet_keys')).toEqual({ value: '{"mnemonic":"new"}', access: DEVICE_ONLY })
  })

  it('moves a secret saved by an older build to device-only access on first read, keeping its value', async () => {
    kc.items.set('wallet_keys', { value: '{"mnemonic":"old"}', access: 'WHEN_UNLOCKED' })
    const s = await load('ios', kc)
    expect(await s.secureGetItem('wallet_keys')).toBe('{"mnemonic":"old"}')
    expect(kc.items.get('wallet_keys')).toEqual({ value: '{"mnemonic":"old"}', access: DEVICE_ONLY })
  })

  it('moves each agent secret too, and only once', async () => {
    kc.items.set('x402.agent.2.secret', { value: 'SAGENT2', access: 'WHEN_UNLOCKED' })
    const s = await load('ios', kc)
    await s.secureGetItem('x402.agent.2.secret')
    await s.secureGetItem('x402.agent.2.secret')
    expect(kc.items.get('x402.agent.2.secret')?.access).toBe(DEVICE_ONLY)
    expect(kc.module.deleteItemAsync.mock.calls.filter(([k]) => k === 'x402.agent.2.secret')).toHaveLength(1)
  })

  it('puts the original back if the rewrite fails, so the wallet is never lost', async () => {
    kc.items.set('wallet_keys', { value: '{"mnemonic":"old"}', access: 'WHEN_UNLOCKED' })
    const s = await load('ios', kc)
    kc.failNextSet()
    expect(await s.secureGetItem('wallet_keys')).toBe('{"mnemonic":"old"}')
    expect(kc.items.get('wallet_keys')?.value).toBe('{"mnemonic":"old"}')
    // The next read tries the move again and succeeds.
    await s.secureGetItem('wallet_keys')
    expect(kc.items.get('wallet_keys')?.access).toBe(DEVICE_ONLY)
  })

  it('leaves non-secret settings alone', async () => {
    kc.items.set('noir-wallet', { value: '{}', access: 'WHEN_UNLOCKED' })
    const s = await load('ios', kc)
    await s.secureGetItem('noir-wallet')
    expect(kc.items.get('noir-wallet')?.access).toBe('WHEN_UNLOCKED')
    expect(kc.module.deleteItemAsync).not.toHaveBeenCalled()
  })

  it('deleting a secret also clears its moved marker', async () => {
    const s = await load('ios', kc)
    kc.items.set('wallet_keys', { value: 'x', access: 'WHEN_UNLOCKED' })
    await s.secureGetItem('wallet_keys')
    await s.secureDeleteItem('wallet_keys')
    expect([...kc.items.keys()]).toEqual([])
  })

  it('does not rewrite secrets on Android (the Keystore is already device-bound)', async () => {
    kc.items.set('wallet_keys', { value: 'x', access: 'n/a' })
    const s = await load('android', kc)
    await s.secureGetItem('wallet_keys')
    expect(kc.module.deleteItemAsync).not.toHaveBeenCalled()
  })
})
