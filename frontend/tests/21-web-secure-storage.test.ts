/** Web builds must never put wallet or agent secrets in localStorage (issue #I). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

function fakeLocalStorage(seed: Record<string, string> = {}) {
  const m = new Map(Object.entries(seed))
  return {
    get length() { return m.size },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, String(v)) },
    removeItem: (k: string) => { m.delete(k) },
    dump: () => Object.fromEntries(m),
  }
}

async function loadWebStorage() {
  vi.resetModules()
  vi.doMock('react-native', () => ({ Platform: { OS: 'web', select: (o: any) => o.web ?? o.default } }))
  return import('@/services/secureStorage')
}

describe('secureStorage on web', () => {
  let ls: ReturnType<typeof fakeLocalStorage>

  beforeEach(() => {
    ls = fakeLocalStorage({
      wallet_keys: '{"mnemonic":"old"}',
      'x402.agent.secret': 'SOLD',
      'x402.agent.3.secret': 'SOLD3',
      'x402.agent.3.public': 'GPUB',
      'noir-wallet': '{}',
    })
    ;(globalThis as any).localStorage = ls
  })

  afterEach(() => {
    delete (globalThis as any).localStorage
    vi.doUnmock('react-native')
    vi.resetModules()
  })

  it('purges secrets an older build left in localStorage', async () => {
    await loadWebStorage()
    expect(Object.keys(ls.dump()).sort()).toEqual(['noir-wallet', 'x402.agent.3.public'])
  })

  it('keeps secrets in memory only, never in localStorage', async () => {
    const s = await loadWebStorage()
    await s.secureSetItem('wallet_keys', '{"mnemonic":"new"}')
    await s.secureSetItem('x402.agent.7.secret', 'SNEW')
    expect(ls.getItem('wallet_keys')).toBeNull()
    expect(ls.getItem('x402.agent.7.secret')).toBeNull()
    expect(await s.secureGetItem('wallet_keys')).toBe('{"mnemonic":"new"}')
    expect(await s.secureGetItem('x402.agent.7.secret')).toBe('SNEW')
    await s.secureDeleteItem('wallet_keys')
    expect(await s.secureGetItem('wallet_keys')).toBeNull()
  })

  it('still persists non-secret state to localStorage', async () => {
    const s = await loadWebStorage()
    await s.secureSetItem('x402.agent.7.public', 'GPUB7')
    expect(ls.getItem('x402.agent.7.public')).toBe('GPUB7')
  })

  it('classifies secret keys', async () => {
    const { isSecretKey } = await loadWebStorage()
    expect(['wallet_keys', 'x402.agent.secret', 'x402.agent.12.secret'].every(isSecretKey)).toBe(true)
    // Card tap-proof keys can forge a tap; the password hash can be brute-forced offline.
    expect(['x402.sun.0a1b2c3d4e5f', 'app_password_hash'].every(isSecretKey)).toBe(true)
    expect(['wallet_list', 'x402.agent.1.public', 'app_password_attempts', 'x402.sun.', 'noir-wallet'].some(isSecretKey)).toBe(false)
  })
})
