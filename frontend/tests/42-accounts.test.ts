import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockSecure = new Map<string, string>()
vi.mock('@/services/secureStorage', () => ({
  secureGetItem: vi.fn((k: string) => Promise.resolve(mockSecure.get(k) ?? null)),
  secureSetItem: vi.fn((k: string, v: string) => { mockSecure.set(k, v); return Promise.resolve() }),
  secureDeleteItem: vi.fn((k: string) => { mockSecure.delete(k); return Promise.resolve() }),
  isSecretKey: () => false,
}))
vi.mock('@/services/stellar-service', () => ({
  stellarService: { setNetwork: vi.fn(), networkName: 'testnet', fundAccount: vi.fn(), accountExists: vi.fn(() => Promise.resolve(false)) },
}))

import { walletService, accountPath } from '@/services/wallet'
import { createAccount, switchAccount, addImportedWallet, removeAccount, wipeAllAccounts, renameAccount, ensureActiveListed, parkedKeysKey, nextAccountIndex, findMoreAccounts, addFoundAccounts, IMPORT_SCAN } from '@/services/accounts'
import { useAppStore } from '@/store/useAppStore'
import { stellarService } from '@/services/stellar-service'

// Public BIP-39 test vectors: never real funds.
const PHRASE_A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const PHRASE_B = 'legal winner thank year wave sausage worth useful legal winner thank yellow'
const device = (hash: string) => ({ id: hash, deviceUidHash: hash, label: hash, status: 'active', createdAt: '' }) as any

beforeEach(async () => {
  mockSecure.clear()
  useAppStore.setState({ devices: [], pendingTxHashes: [], transactions: [], user: { id: 'u', stellarPublicKey: '', role: 'consumer' } as any })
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

  it('nextAccountIndex: the lowest number not on this phone, counting only the same phrase', () => {
    const list = [
      { label: 'a', stellarPublic: 'ROOT', createdAt: '', accountIndex: 0 },
      { label: 'b', stellarPublic: 'X', createdAt: '', accountIndex: 1, rootPublic: 'ROOT' },
      { label: 'c', stellarPublic: 'Z', createdAt: '', accountIndex: 3, rootPublic: 'ROOT' },
      { label: 'd', stellarPublic: 'Y', createdAt: '', accountIndex: 2, rootPublic: 'OTHER' },
    ]
    expect(nextAccountIndex(list, 'ROOT')).toBe(2)
    expect(nextAccountIndex(list, 'NEW')).toBe(1)
    // Account 0 itself was removed: it comes back too.
    expect(nextAccountIndex(list.slice(1), 'ROOT', 1)).toBe(0)
  })
})

describe('getting accounts back', () => {
  it('Create account restores a removed account with the same keys', async () => {
    const a = (await walletService.loadKeys())!
    const b = await createAccount()
    const c = await createAccount()
    await switchAccount(a.stellarPublic)
    await removeAccount(b.stellarPublic)
    const again = await createAccount()
    expect(again.stellarPublic).toBe(b.stellarPublic)
    expect(again.stellarSecret).toBe(b.stellarSecret)
    expect((await createAccount()).accountIndex).toBe(3)
    expect(mockSecure.has(parkedKeysKey(c.stellarPublic))).toBe(true)
  })

  it('a card key revoked before the removal is never handed out again', async () => {
    const a = (await walletService.loadKeys())!
    const b = await createAccount()
    expect((await walletService.allocateAgentIndex()).index).toBe(2)
    await walletService.retireAgentIndex(2)
    await switchAccount(a.stellarPublic)
    await removeAccount(b.stellarPublic)
    await createAccount()
    expect(await walletService.isAgentIndexRetired(2)).toBe(true)
    expect((await walletService.allocateAgentIndex()).index).toBe(3)
  })

  it('import finds the phrase\'s other accounts on the network, and only those', async () => {
    const [, , two] = await walletService.deriveAccounts(PHRASE_B, [0, 1, 2])
    const exists = vi.mocked(stellarService.accountExists)
    exists.mockClear()
    exists.mockImplementation((pub: string) => Promise.resolve(pub === two.stellarPublic))
    const found = await findMoreAccounts(PHRASE_B)
    expect(exists).toHaveBeenCalledTimes(IMPORT_SCAN)
    expect(found.map((k) => k.accountIndex)).toEqual([2])

    const root = await walletService.deriveKeys(PHRASE_B, 'Savings')
    await addImportedWallet(root)
    expect(await addFoundAccounts(found)).toBe(1)
    expect(await addFoundAccounts(found)).toBe(0)
    expect((await walletService.loadKeys())!.stellarPublic).toBe(root.stellarPublic)
    await switchAccount(two.stellarPublic)
    expect((await walletService.loadKeys())!.stellarSecret).toBe(two.stellarSecret)
  })

  it('import never replaces an account already here, and survives being offline', async () => {
    const a = (await walletService.loadKeys())!
    const b = await createAccount()
    await renameAccount(b.stellarPublic, 'Shop')
    await switchAccount(a.stellarPublic)
    const before = mockSecure.get(parkedKeysKey(b.stellarPublic))
    expect(await addFoundAccounts(await walletService.deriveAccounts(PHRASE_A, [1]))).toBe(0)
    expect(mockSecure.get(parkedKeysKey(b.stellarPublic))).toBe(before)
    vi.mocked(stellarService.accountExists).mockRejectedValue(new Error('offline'))
    expect(await findMoreAccounts(PHRASE_A)).toEqual([])
  })
})

describe('what goes with an account', () => {
  it('the name shown next to an address is the active account\'s label', async () => {
    const name = () => useAppStore.getState().user!.displayName
    const a = (await walletService.loadKeys())!
    await renameAccount(a.stellarPublic, 'Ana')
    expect(name()).toBe('Ana')
    const b = await createAccount()
    expect(name()).toBe('Account 2')
    await renameAccount(a.stellarPublic, 'Ana M')
    expect(name()).toBe('Account 2')
    await switchAccount(a.stellarPublic)
    expect(name()).toBe('Ana M')
    await switchAccount(b.stellarPublic)
    expect(name()).toBe('Account 2')
  })

  it('failed and pending payments come back after switching away and back', async () => {
    const a = (await walletService.loadKeys())!
    const tx = (id: string, status: string) => ({ id, status, merchantName: 'Sent · GABC', createdAt: '2026-01-01', amountCents: 100 }) as any
    useAppStore.setState({ transactions: [tx('local-1', 'failed'), tx('local-2', 'pending'), tx('99', 'confirmed')] })
    await createAccount()
    expect(useAppStore.getState().transactions).toEqual([])
    await switchAccount(a.stellarPublic)
    expect(useAppStore.getState().transactions.map((t) => t.id)).toEqual(['local-1', 'local-2'])
  })

  it('a rename while the list is being read loses neither', async () => {
    const a = (await walletService.loadKeys())!
    await Promise.all([createAccount(), renameAccount(a.stellarPublic, 'Ana'), ensureActiveListed()])
    expect((await walletService.getWalletList()).map((w) => w.label)).toEqual(['Ana', 'Account 2'])
  })
})
