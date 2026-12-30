// The owner's phone follows a request's status in the background while the owner decides.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => {
  process.env.EXPO_PUBLIC_RELAY_URL = 'https://relay.invalid'
  return new Map<string, string>()
})
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => disk.get(k) ?? null,
    setItem: async (k: string, v: string) => { disk.set(k, v) },
    removeItem: async (k: string) => { disk.delete(k) },
  },
}))
vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
}))
vi.mock('expo-notifications', () => ({ scheduleNotificationAsync: async () => 'n' }))
vi.mock('@/services/paymentNotifier', () => ({ PAYMENTS_CHANNEL: 'payments' }))
vi.mock('@/services/secureStorage', () => ({ secureGetItem: async () => null, secureSetItem: async () => {}, secureDeleteItem: async () => {} }))
vi.mock('@/components/popup/Popup', () => ({ popup: { sign: () => h.approve() } }))
const h = vi.hoisted(() => ({
  store: { devices: [] as unknown[], user: null, addPendingTxHash: (_h: string) => {} },
  pay: async (): Promise<string> => 'f'.repeat(64), approve: async (): Promise<boolean> => true, agentSecret: '', agent: '', asset: '',
}))
vi.mock('@/store/useAppStore', () => ({ useAppStore: { getState: () => h.store } }))
vi.mock('@/domain/x402', () => ({
  tokenLabel: () => 'XLM',
  x402: {
    resolveAgentIndex: async () => 1,
    getAgentSecret: async () => h.agentSecret,
    getAgentPolicy: async () => ({ agent: h.agent, asset: h.asset, maxAmountStroops: 0n, expiresAt: 0n, periodSecs: 0, dailyCapStroops: 0n }),
    getDailyRemaining: async () => ({ remaining: null }),
    getEscrowBalance: async () => 10n ** 12n,
    authorizeFromEscrow: () => h.pay(),
  },
}))
import { Keypair } from '@stellar/stellar-sdk'
import { createPaymentRequest, signPaymentRequest } from '@noirx402/agent-sdk'
import { Config } from '@/constants/config'

const HASH = 'ab'.repeat(32)
const PAID = 'f'.repeat(64)
const agent = Keypair.random()
const shop = Keypair.random()
Object.assign(h, { agentSecret: agent.secret(), agent: agent.publicKey(), asset: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC' })
h.store.devices = [{ id: 'c1', label: 'Card', deviceUidHash: HASH, agentPublicKey: agent.publicKey() }]

/** The relay: one open request, and what it says about that request's status. */
let open: { id: string; signed: unknown }[] = []
let status: () => unknown = () => reply(200, { status: 'pending' })
let looks = 0
let results: unknown[] = []
/** What the relay answers to a report. */
let heard = 200
const reply = (code: number, body: unknown = {}) => ({ ok: code < 400, status: code, json: async () => body })
const request = (id: string) => ({
  id, signed: signPaymentRequest(createPaymentRequest({ network: Config.networkPassphrase, deviceHash: HASH, merchant: shop.publicKey(), asset: h.asset, amount: 100_000n }), shop.secret()),
})
const relay = async (url: string, init: any = {}) => {
  if (url.endsWith('/requests')) return reply(200, { requests: open })
  if (url.endsWith('/result')) { results.push(JSON.parse(init.body)); return reply(heard) }
  looks++
  return status()
}
const after = <T,>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms))
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const pay = vi.fn(async () => PAID)

let run: () => Promise<void>
beforeEach(async () => {
  vi.resetModules()
  run = (await import('@/services/ownerRelay')).checkRelayOnce
  vi.useFakeTimers({ now: Date.now() })
  vi.stubGlobal('fetch', relay)
  disk.clear(); open = [request('r1')]; looks = 0; results = []; heard = 200; pay.mockClear(); h.pay = pay; h.approve = () => after(10_000, true)
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('a request on the owner’s phone', () => {
  it('is finished when the relay lists it as paid meanwhile', async () => {
    let paid = false
    status = () => reply(200, { status: paid ? 'paid' : 'pending' })
    void run()
    await pass(2_000)
    paid = true
    await pass(10_000)
    expect(pay).not.toHaveBeenCalled()
    expect(results).toEqual([])
    // It stays handled: no second question on the next check.
    const ask = vi.fn(async () => true)
    h.approve = ask
    await run()
    expect(ask).not.toHaveBeenCalled()
  })
  it.each([
    ['is still open', () => reply(200, { status: 'pending' })],
    ['has expired', () => reply(200, { status: 'expired' })],
    ['is unknown to the relay', () => reply(404)],
    ['can’t be read', () => reply(500)],
    ['is answered with something else', () => reply(200, null)],
    ['can’t be looked up offline', () => { throw new Error('Network request failed') }],
    ['gets no answer', () => new Promise(() => {})],
  ])('is paid right after Approve when it %s', async (_name, answer) => {
    status = answer
    void run()
    await pass(9_900)
    expect(pay).not.toHaveBeenCalled()
    await pass(100)
    expect(pay).toHaveBeenCalledOnce()
    await pass(1_000)
    expect(results).toEqual([{ status: 'paid', txHash: PAID }])
  })
  it('gets one answer: once paid, it is not answered again after its time is over', async () => {
    status = () => reply(200, { status: 'pending' })
    heard = 503
    void run()
    await pass(10_500)
    expect(results).toEqual([{ status: 'paid', txHash: PAID }])
    vi.setSystemTime((open[0].signed as any).request.expiresAt * 1000 + 1_500)
    await run()
    await pass(30_000)
    expect(pay).toHaveBeenCalledOnce()
    expect(results.length).toBeGreaterThan(1)
    expect(results.filter((r: any) => r.status !== 'paid')).toEqual([])
  })
  it('is declined when its time was over before it was handled', async () => {
    vi.setSystemTime((open[0].signed as any).request.expiresAt * 1000 + 1_500)
    await run()
    expect(pay).not.toHaveBeenCalled()
    expect(results).toEqual([{ status: 'declined', reason: 'Request refused (expired)' }])
  })
  it('is no longer looked up once it is answered', async () => {
    status = () => reply(200, { status: 'pending' })
    void run()
    await pass(11_000)
    const seen = looks
    expect(seen).toBeGreaterThan(1)
    open = []
    await pass(60_000)
    expect(looks).toBe(seen)
  })
})
