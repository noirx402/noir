// Erasing the phone also erases every card's settings, for all accounts. Unlinking and
// removing one account leave them as they are.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const secure = vi.hoisted(() => new Map<string, string>())
const plain = vi.hoisted(() => new Map<string, string>())
const failing = vi.hoisted(() => new Set<string>())
vi.mock('@/services/secureStorage', () => ({
  secureGetItem: async (k: string) => secure.get(k) ?? null,
  secureSetItem: async (k: string, v: string) => { secure.set(k, v) },
  secureDeleteItem: async (k: string) => { if (failing.has(k)) throw new Error('storage'); secure.delete(k) },
  isSecretKey: () => false,
}))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async (k: string) => plain.get(k) ?? null,
  setItem: async (k: string, v: string) => { plain.set(k, v) },
  removeItem: async (k: string) => { plain.delete(k) },
} }))

import { createAccount, addImportedWallet, removeAccount, switchAccount } from '@/services/accounts'
import { eraseWallet } from '@/services/eraseWallet'
import { walletService } from '@/services/wallet'
import { handleOwnerRequest, removeCardSun, getAutoApprove, getCardSun, isKnownPayee, rememberPayee, setAutoApprove, setCardSun, DEFAULT_AUTO_APPROVE_STROOPS } from '@/services/paymentRelay'
import { Keypair, Networks } from '@stellar/stellar-sdk'
import { createPaymentRequest, signPaymentRequest } from '@noirx402/agent-sdk'
import { stellarService } from '@/services/stellar-service'
import { useAppStore } from '@/store/useAppStore'

// Public BIP-39 test vector: never real funds.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const [CARD_A, CARD_B, ODD] = ['aa', 'bb', 'cc'].map((b) => b.repeat(32))
const device = (hash: string) => ({ id: hash, deviceUidHash: hash, label: 'Card', status: 'active', createdAt: '' }) as any

async function settingsFor(hash: string) {
  for (const k of ['policy', 'frozen', 'unfinished']) secure.set(`x402.${k}.${hash}`, '{}')
  await setCardSun(hash, { metaReadKey: '0'.repeat(32), fileReadKey: '1'.repeat(32), uid: '04', lastCounter: 1 })
  await setAutoApprove(hash, 50n)
}
const left = () => [...secure.keys(), ...plain.keys()].filter((k) => /^(x402\.(policy|frozen|unfinished|sun)|noir\.autoApprove)\./.test(k))

beforeEach(async () => {
  vi.restoreAllMocks()
  secure.clear(); plain.clear(); failing.clear()
  vi.spyOn(stellarService, 'accountExists').mockResolvedValue(false)
  useAppStore.setState({ devices: [], pendingTxHashes: [], transactions: [], user: { id: 'u', stellarPublicKey: '', role: 'consumer' } as any })
  await addImportedWallet(await walletService.deriveKeys(PHRASE, 'Main'))
  useAppStore.getState().setDevices([device(CARD_A)])
  await settingsFor(CARD_A)
})

describe('erasing the phone', () => {
  it('removes the settings of every account’s cards', async () => {
    await createAccount()
    useAppStore.getState().setDevices([device(CARD_B)])
    await settingsFor(CARD_B)
    await rememberPayee('GSHOP')
    plain.set('noir.relay.unsentReports', '[]')
    plain.set('noir.tap.accepted', '[]')
    for (const h of [CARD_A, CARD_B]) secure.set(`noir.cardPin.${h}`, '{}')

    await eraseWallet()

    expect(left()).toEqual([])
    expect([...secure.keys()].filter((k) => k.startsWith('noir.cardPin.'))).toEqual([])
    expect(await getCardSun(CARD_A)).toBeNull()
    expect(await getAutoApprove(CARD_B)).toBe(DEFAULT_AUTO_APPROVE_STROOPS)
    expect(await isKnownPayee('GSHOP')).toBe(false)
    expect(plain.has('noir.relay.unsentReports')).toBe(false)
    expect(plain.has('noir.tap.accepted')).toBe(false)
    expect(useAppStore.getState().devices).toEqual([])
  })

  it('also finds a card known only from its agent key', async () => {
    secure.set('x402.agents.index', '[2]')
    secure.set('x402.agent.2.device', ODD)
    await settingsFor(ODD)
    await createAccount()
    await eraseWallet()
    expect(left()).toEqual([])
  })

  it('still finishes when one setting can’t be removed', async () => {
    failing.add(`x402.policy.${CARD_A}`)
    await eraseWallet()
    expect(left()).toEqual([`x402.policy.${CARD_A}`])
    expect(await walletService.loadKeys()).toBeNull()
    expect(useAppStore.getState().devices).toEqual([])
  })
})

describe('anything less than an erase', () => {
  it('keeps them when one account is removed or a card leaves the list', async () => {
    const first = (await walletService.loadKeys())!.stellarPublic
    const second = await createAccount()
    useAppStore.getState().setDevices([device(CARD_B)])
    await settingsFor(CARD_B)
    const before = left().sort()
    await switchAccount(first)
    await removeAccount(second.stellarPublic)
    useAppStore.getState().removeDevice(CARD_A)
    expect(left().sort()).toEqual(before)
    expect(before).toHaveLength(10)
  })
})

describe('a payment that is waiting for its owner', () => {
  // AN12196 example: counter 61, all-zero keys.
  const keys = { metaReadKey: '00'.repeat(16), fileReadKey: '00'.repeat(16), uid: '04DE5F1EACC040', lastCounter: 60 }
  const sun = { picc: 'ef963ff7828658a599f3041510671e88', cmac: '94eed9ee65337086' }
  const asset = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
  async function answer(meanwhile: () => Promise<void>, ok: boolean) {
    const [shop, agent] = [Keypair.random(), Keypair.random()]
    const request = signPaymentRequest(createPaymentRequest({ network: Networks.TESTNET, deviceHash: CARD_A, merchant: shop.publicKey(), asset, amount: 10_000_000n, label: 'Kape', sun }), shop.secret())
    await setCardSun(CARD_A, keys)
    return handleOwnerRequest('id', request, { deviceHash: CARD_A, label: 'Card', agentIndex: 0, agentPublicKey: agent.publicKey(), agentSecret: agent.secret() }, {
      networkPassphrase: Networks.TESTNET,
      getPolicy: async () => ({ agent: agent.publicKey(), asset, maxAmount: 500_000_000n, expiresAt: null, periodSecs: 0, periodCap: 0n }),
      getDailyRemaining: async () => null, getEscrow: async () => 500_000_000n, getAutoApprove: async () => 0n,
      getSun: getCardSun, setSun: setCardSun, seen: async () => false, markSeen: async () => {},
      pay: async () => 'f'.repeat(64), report: async () => {},
      confirm: async () => { await meanwhile(); return ok },
    })
  }

  it.each([[true, 'paid'], [false, 'declined']] as const)('leaves removed tap keys removed (answer %s)', async (ok, outcome) => {
    expect((await answer(() => removeCardSun(CARD_A), ok)).outcome).toBe(outcome)
    expect(await getCardSun(CARD_A)).toBeNull()
  })

  it('saves the tap’s counter when the keys are still there', async () => {
    expect((await answer(async () => {}, true)).outcome).toBe('paid')
    expect(await getCardSun(CARD_A)).toEqual({ ...keys, lastCounter: 61 })
  })
})
