// When the monitor settles payments still open from before the app was closed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const svc = vi.hoisted(() => ({ getTransactionStatus: vi.fn(), getPaymentStatus: vi.fn(), setNetwork: vi.fn(), networkName: 'testnet' }))
vi.mock('@/services/stellar-service', () => ({ stellarService: svc }))
import { useAppStore } from '@/store/useAppStore'
import { noteSent, startLocalTx } from '@/lib/localTx'
import { settleLeftovers, startTxMonitor, stopTxMonitor } from '@/services/txMonitor'

const MINUTE = 60_000
const HASH = 'cd'.repeat(32)
const entry = () => useAppStore.getState().transactions[0]
/** An entry made at `at` whose hash was saved. */
function leftover(at: number) {
  const id = startLocalTx({ merchantName: 'Sent', amountCents: 100, direction: 'out' })
  noteSent(id)(HASH)
  useAppStore.getState().updateTransaction(id, { createdAt: new Date(at).toISOString() })
}
beforeEach(() => {
  useAppStore.setState({ transactions: [], pendingTxHashes: [] })
  svc.getTransactionStatus.mockReset().mockResolvedValue({ status: 'NOT_FOUND' })
  svc.getPaymentStatus.mockReset().mockResolvedValue('not_found')
})
afterEach(() => { stopTxMonitor(); vi.useRealTimers() })

describe('an entry older than five minutes that Stellar doesn’t list', () => {
  const started = Date.parse('2026-12-01T10:00:00Z')
  it('stays Pending for the first minute after the app starts, then settles', async () => {
    leftover(started - 6 * MINUTE)
    await settleLeftovers(started + 2_000, started)
    expect(entry()).toMatchObject({ status: 'pending', sentHash: HASH })
    await settleLeftovers(started + MINUTE, started)
    expect(entry()).toMatchObject({ status: 'pending', sentHash: HASH })
    await settleLeftovers(started + MINUTE + 1, started)
    expect(entry()).toMatchObject({ status: 'failed', stellarTxHash: null })
  })
  it('settles at once when Stellar lists it', async () => {
    leftover(started - 6 * MINUTE)
    svc.getPaymentStatus.mockResolvedValue('confirmed')
    await settleLeftovers(started + 2_000, started)
    expect(entry()).toMatchObject({ status: 'confirmed', stellarTxHash: HASH })
  })
})

describe('rounds of the running monitor', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.now() })
    leftover(Date.now() - 60 * MINUTE)
  })
  it('wait for the round before them, while queued payments keep their own pace', async () => {
    let answer!: (v: unknown) => void
    svc.getTransactionStatus.mockImplementation((h: string) => (h === HASH ? new Promise((r) => { answer = r }) : Promise.resolve({ status: 'NOT_FOUND' })))
    useAppStore.getState().addPendingTxHash('queued')
    const asked = (h: string) => svc.getTransactionStatus.mock.calls.filter(([x]) => x === h).length
    startTxMonitor()
    await vi.advanceTimersByTimeAsync(18_500)
    expect(asked(HASH)).toBe(1)
    expect(asked('queued')).toBe(4)
    answer({ status: 'NOT_FOUND' })
    await vi.advanceTimersByTimeAsync(6_000)
    expect(asked(HASH)).toBe(2)
    answer({ status: 'NOT_FOUND' }) // ends this round too
    await vi.advanceTimersByTimeAsync(100)
  })
  it('go on after one that ended in an error', async () => {
    const read = vi.spyOn(useAppStore, 'getState')
    startTxMonitor()
    await vi.advanceTimersByTimeAsync(100)
    const before = svc.getTransactionStatus.mock.calls.length
    // Both parts of one round read the store first; the second read is the leftovers'.
    const state = useAppStore.getState()
    read.mockImplementationOnce(() => state).mockImplementationOnce(() => { throw new Error('store') })
    await vi.advanceTimersByTimeAsync(6_000)
    expect(svc.getTransactionStatus.mock.calls.length).toBe(before)
    read.mockRestore()
    await vi.advanceTimersByTimeAsync(6_000)
    expect(svc.getTransactionStatus.mock.calls.length).toBe(before + 1)
  })
})
