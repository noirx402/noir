// The owner's phone keeps telling the relay about a payment until it is heard.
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
vi.mock('@/components/popup/Popup', () => ({ popup: { sign: async () => true } }))
const h = vi.hoisted(() => ({
  store: { devices: [] as unknown[], user: null, addPendingTxHash: (_h: string) => {} },
  pay: async (): Promise<string> => 'f'.repeat(64), agentSecret: '', agent: '', asset: '',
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

/** The relay: open requests, and what it answers to each report (`null` = no answer at all). */
let open: { id: string; signed: unknown }[] = []
let answers: (number | Error | null)[] = []
let reports: { id: string; body: any }[] = []
const reply = (status: number, body: unknown = {}) => ({ ok: status < 400, status, json: async () => body })
const request = (id: string) => ({
  id, signed: signPaymentRequest(createPaymentRequest({ network: Config.networkPassphrase, deviceHash: HASH, merchant: shop.publicKey(), asset: h.asset, amount: 100_000n }), shop.secret()),
})
const relay = async (url: string, init: any = {}) => {
  if (url.endsWith('/requests')) return reply(200, { requests: open })
  const id = /requests\/(\w+)\/result$/.exec(url)?.[1]
  if (!id) return reply(200, { status: 'pending' })
  reports.push({ id, body: JSON.parse(init.body) })
  const a = answers.length > 1 ? answers.shift()! : answers[0]
  if (a instanceof Error) throw a
  if (a === null) return new Promise<never>(() => {})
  if (a < 400) open = open.filter((r) => r.id !== id)
  return reply(a, a < 400 ? {} : { error: { message: 'no' } })
}
/** The app as it is right after a start. */
const start = async () => { vi.resetModules(); return import('@/services/ownerRelay') }
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers({ now: Date.now() })
  vi.stubGlobal('fetch', relay)
  disk.clear(); open = []; answers = [200]; reports = []; h.pay = async () => PAID
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('reporting a paid tap', () => {
  it('is sent once when the relay hears it, and nothing stays behind', async () => {
    const { checkRelayOnce } = await start()
    open = [request('r1')]
    await checkRelayOnce()
    await pass(120_000)
    expect(reports).toEqual([{ id: 'r1', body: { status: 'paid', txHash: PAID } }])
    expect([...disk.values()].join()).not.toContain(PAID)
  })
  it.each([['the network drops', new Error('Network request failed')], ['the relay is busy', 503], ['nothing answers', null]])('is sent again when %s', async (_n, first) => {
    const { checkRelayOnce } = await start()
    open = [request('r1')]; answers = [first, first, 200]
    void checkRelayOnce()
    await pass(45_000)
    expect(reports.map((r) => r.body)).toEqual(Array(3).fill({ status: 'paid', txHash: PAID }))
  })
  it.each([404, 409])('stops at %s', async (status) => {
    const { checkRelayOnce } = await start()
    open = [request('r1')]; answers = [503, status]
    await checkRelayOnce()
    await pass(300_000)
    expect(reports).toHaveLength(2)
    expect([...disk.values()].join()).not.toContain(PAID)
  })
  it('gives up after a limited number of tries', async () => {
    const { checkRelayOnce } = await start()
    open = [request('r1')]; answers = [new Error('offline')]
    await checkRelayOnce()
    await pass(600_000)
    const tries = reports.length
    expect(tries).toBeGreaterThan(5)
    expect(tries).toBeLessThanOrEqual(15)
    await pass(600_000)
    expect(reports).toHaveLength(tries)
  })
  it('does not hold up the next request', async () => {
    const { checkRelayOnce } = await start()
    const pay = vi.fn(async () => PAID)
    h.pay = pay
    open = [request('r1'), request('r2')]; answers = [null]
    void checkRelayOnce()
    await pass(500)
    expect(pay).toHaveBeenCalledTimes(2)
  })
  it('goes on after a restart', async () => {
    let app = await start()
    open = [request('r1')]; answers = [new Error('offline')]
    void app.checkRelayOnce()
    await pass(500)
    expect([...disk.values()].join()).toContain(PAID)
    vi.clearAllTimers()
    reports = []; answers = [200]
    app = await start()
    const stop = app.startOwnerRelay()
    await pass(500)
    stop()
    expect(reports).toEqual([{ id: 'r1', body: { status: 'paid', txHash: PAID } }])
    expect([...disk.values()].join()).not.toContain(PAID)
  })
  it('drops a report the relay can no longer know, also after a restart', async () => {
    let app = await start()
    open = [request('r1')]; answers = [new Error('offline')]
    void app.checkRelayOnce()
    await pass(500)
    vi.clearAllTimers()
    vi.setSystemTime(Date.now() + 10 * 60_000)
    reports = []; open = []; answers = [200]
    app = await start()
    app.startOwnerRelay()()
    await pass(500)
    expect(reports).toEqual([])
    expect([...disk.values()].join()).not.toContain(PAID)
  })
})
