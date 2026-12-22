import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockSecure = new Map<string, string>()
vi.mock('@/services/secureStorage', () => ({
  secureGetItem: vi.fn((k: string) => Promise.resolve(mockSecure.get(k) ?? null)),
  secureSetItem: vi.fn((k: string, v: string) => { mockSecure.set(k, v); return Promise.resolve() }),
  secureDeleteItem: vi.fn((k: string) => { mockSecure.delete(k); return Promise.resolve() }),
  isSecretKey: () => false,
}))
vi.mock('@/services/stellar-service', () => ({
  stellarService: { setNetwork: vi.fn(), networkName: 'testnet', fundAccount: vi.fn() },
}))

import { walletService, accountPath } from '@/services/wallet'
import { createAccount, switchAccount, addImportedWallet, removeAccount, wipeAllAccounts, renameAccount, ensureActiveListed, parkedKeysKey, nextAccountIndex } from '@/services/accounts'
import { useAppStore } from '@/store/useAppStore'

// Public BIP-39 test vectors: never real funds.
const PHRASE_A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const PHRASE_B = 'legal winner thank year wave sausage worth useful legal winner thank yellow'
const device = (hash: string) => ({ id: hash, deviceUidHash: hash, label: hash, status: 'active', createdAt: '' }) as any

beforeEach(async () => {
  mockSecure.clear()
  useAppStore.setState({ devices: [], pendingTxHashes: [], user: { id: 'u', stellarPublicKey: '', role: 'consumer' } as any })
  const a = await walletService.deriveKeys(PHRASE_A, 'Main')
  await addImportedWallet(a)
})

describe('several accounts on one phone (Freighter-style)', () => {
  it('account 0 is unchanged and the SEP-0005 vector holds; account N uses m/44\'/148\'/N\'', async () => {
    expect(accountPath(0)).toBe("m/44'/148'/0'")
    expect(accountPath(3)).toBe("m/44'/148'/3'")
    const a0 = await walletService.deriveKeys(PHRASE_A)
    const a1 = await walletService.deriveKeys(PHRASE_A, undefined, 1)
    // SEP-0005 test 5 ("abandon … about"), accounts 0 and 1.
    expect(a0.stellarPublic).toBe('GB3JDWCQJCWMJ3IILWIGDTQJJC5567PGVEVXSCVPEQOTDN64VJBDQBYX')
    expect(a1.stellarPublic).toBe('GDVSYYTUAJ3ACHTPQNSTQBDQ4LDHQCMNY4FCEQH5TJUMSSLWQSTG42MV')
    expect(a1.rootPublic).toBe(a0.stellarPublic)
    // Card agents of account 1 never collide with account 0's.
    expect(walletService.deriveAgentAt(PHRASE_A, 2, 1).public).not.toBe(walletService.deriveAgentAt(PHRASE_A, 2, 0).public)
  })

  it('Create account adds the next account on the same phrase and makes it active', async () => {
    const before = (await walletService.loadKeys())!
    const k = await createAccount()
    expect(k.accountIndex).toBe(1)
    expect(k.label).toBe('Account 2')
    expect((await walletService.loadKeys())!.stellarPublic).toBe(k.stellarPublic)
    expect(useAppStore.getState().user!.stellarPublicKey).toBe(k.stellarPublic)
    const list = await walletService.getWalletList()
    expect(list.map((w) => w.stellarPublic)).toEqual([before.stellarPublic, k.stellarPublic])
    expect(list[1].rootPublic).toBe(before.stellarPublic)
    expect((await createAccount()).accountIndex).toBe(2)
  })

  it('switching keeps each account\'s own keys and cards', async () => {
    const a = (await walletService.loadKeys())!
    mockSecure.set('x402.agents.index', '[2]')
    mockSecure.set('x402.agent.2.secret', 'SA-CARD-OF-A')
    useAppStore.getState().setDevices([device('cardA')])

    const b = await createAccount()
    expect(mockSecure.get('x402.agent.2.secret')).toBeUndefined()
    expect(useAppStore.getState().devices).toEqual([])
    mockSecure.set('x402.agents.index', '[2]')
    mockSecure.set('x402.agent.2.secret', 'SA-CARD-OF-B')
    useAppStore.getState().setDevices([device('cardB')])

    await switchAccount(a.stellarPublic)
    expect((await walletService.loadKeys())!.stellarPublic).toBe(a.stellarPublic)
    expect(mockSecure.get('x402.agent.2.secret')).toBe('SA-CARD-OF-A')
    expect(useAppStore.getState().devices.map((d) => d.deviceUidHash)).toEqual(['cardA'])
    expect(await walletService.getActiveWalletIndex()).toBe(0)

    await switchAccount(b.stellarPublic)
    expect(mockSecure.get('x402.agent.2.secret')).toBe('SA-CARD-OF-B')
    expect(useAppStore.getState().devices.map((d) => d.deviceUidHash)).toEqual(['cardB'])
  })

  it('importing another phrase keeps the first wallet (it used to be overwritten)', async () => {
    const a = (await walletService.loadKeys())!
    const b = await walletService.deriveKeys(PHRASE_B, 'Savings')
    await addImportedWallet(b)
    expect((await walletService.loadKeys())!.stellarPublic).toBe(b.stellarPublic)
    expect(mockSecure.has(parkedKeysKey(a.stellarPublic))).toBe(true)
    await switchAccount(a.stellarPublic)
    expect((await walletService.loadKeys())!.mnemonic).toBe(PHRASE_A)
  })

  it('an account whose keys are not on the phone cannot be switched to; the active one cannot be removed', async () => {
    await expect(switchAccount('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF')).rejects.toThrow(/recovery phrase/)
    const a = (await walletService.loadKeys())!
    await expect(removeAccount(a.stellarPublic)).rejects.toThrow(/Switch to another/)
    const b = await createAccount()
    await switchAccount(a.stellarPublic)
    await removeAccount(b.stellarPublic)
    expect(mockSecure.has(parkedKeysKey(b.stellarPublic))).toBe(false)
    expect((await walletService.getWalletList()).map((w) => w.stellarPublic)).toEqual([a.stellarPublic])
  })

  it('the name chosen during setup replaces the default label, but never a chosen one', async () => {
    const a = (await walletService.loadKeys())!
    await renameAccount(a.stellarPublic, 'My Wallet')
    useAppStore.setState({ user: { ...useAppStore.getState().user!, displayName: 'Ana' } })
    await ensureActiveListed()
    expect((await walletService.getWalletList())[0].label).toBe('Ana')
    await renameAccount(a.stellarPublic, 'Savings')
    await ensureActiveListed()
    expect((await walletService.getWalletList())[0].label).toBe('Savings')
  })

  it('reset erases every account, not just the active one', async () => {
    await createAccount()
    await addImportedWallet(await walletService.deriveKeys(PHRASE_B, 'Savings'))
    mockSecure.set('app_password_hash', 'x')
    await wipeAllAccounts()
    expect([...mockSecure.keys()].filter((k) => /wallet_|app_password/.test(k))).toEqual([])
    expect([...mockSecure.values()].join()).not.toContain('abandon')
  })

  it('nextAccountIndex counts only accounts on the same phrase', () => {
    const list = [
      { label: 'a', stellarPublic: 'ROOT', createdAt: '', accountIndex: 0 },
      { label: 'b', stellarPublic: 'X', createdAt: '', accountIndex: 4, rootPublic: 'ROOT' },
      { label: 'c', stellarPublic: 'Y', createdAt: '', accountIndex: 9, rootPublic: 'OTHER' },
    ]
    expect(nextAccountIndex(list, 'ROOT')).toBe(5)
    expect(nextAccountIndex(list, 'NEW')).toBe(1)
  })
})
