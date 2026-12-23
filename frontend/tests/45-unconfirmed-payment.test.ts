import { describe, it, expect, vi, beforeEach } from 'vitest'

const svc = vi.hoisted(() => ({
  submitPayment: vi.fn(), invalidateBalance: vi.fn(), setNetwork: vi.fn(), networkName: 'testnet',
  getTransactionStatus: vi.fn(), getPaymentStatus: vi.fn(),
}))
vi.mock('@/services/stellar-service', () => ({ stellarService: svc }))
vi.mock('@/services/wallet', () => ({ walletService: { loadKeys: async () => ({ stellarSecret: 'S', stellarPublic: 'G' }) } }))

import { sendToken, sendXlm } from '@/lib/sendPayment'
import { poll, GIVE_UP_AFTER_MS } from '@/services/txMonitor'
import { useAppStore } from '@/store/useAppStore'

const tx = () => useAppStore.getState().transactions[0]
const send = () => sendXlm({ destination: 'GDEST', amountXlm: 5, label: 'Sent' })

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({ transactions: [], pendingTxHashes: [] })
})

describe('a payment Stellar never answered', () => {
  beforeEach(() => svc.submitPayment.mockResolvedValue({ error: 'timed out', unconfirmedHash: 'h1' }))

  it('stays Pending with its hash, never Failed', async () => {
    await expect(send()).rejects.toMatchObject({ unconfirmedHash: 'h1' })
    expect(tx()).toMatchObject({ status: 'pending', stellarTxHash: 'h1' })
    expect(useAppStore.getState().pendingTxHashes).toEqual(['h1'])
  })
  it('turns Confirmed once Stellar shows it', async () => {
    await send().catch(() => {})
    svc.getTransactionStatus.mockResolvedValue({ status: 'NOT_FOUND' })
    svc.getPaymentStatus.mockResolvedValue('confirmed')
    await poll()
    expect(tx().status).toBe('confirmed')
    expect(useAppStore.getState().pendingTxHashes).toEqual([])
  })
  it('turns Failed only when it is unknown to Stellar long after it expired', async () => {
    await send().catch(() => {})
    svc.getTransactionStatus.mockResolvedValue({ status: 'NOT_FOUND' })
    svc.getPaymentStatus.mockResolvedValue('not_found')
    await poll()
    expect(tx().status).toBe('pending')
    await poll(Date.now() + GIVE_UP_AFTER_MS + 1000)
    expect(tx()).toMatchObject({ status: 'failed', errorMessage: expect.stringContaining('nothing was sent') })
  })
  it('being offline while checking proves nothing: still Pending', async () => {
    await send().catch(() => {})
    svc.getTransactionStatus.mockResolvedValue({ status: 'NOT_FOUND' })
    svc.getPaymentStatus.mockRejectedValue(new Error('Network Error'))
    await poll(Date.now() + GIVE_UP_AFTER_MS + 1000)
    expect(tx().status).toBe('pending')
  })
})

it('a refused payment is Failed, and a token payment keeps its token', async () => {
  svc.submitPayment.mockResolvedValue({ error: 'Not enough USDC' })
  await expect(sendToken({ destination: 'GDEST', code: 'USDC', issuer: 'GI', amount: '2', label: 'Sent' })).rejects.toThrow('Not enough')
  expect(tx()).toMatchObject({ status: 'failed', assetCode: 'USDC' })
})

it('hands a scanned memo ID to the payment, and keeps a tiny amount’s decimals', async () => {
  svc.submitPayment.mockResolvedValue({ hash: 'h-memo' })
  await sendXlm({ destination: 'GDEST', amountXlm: 0.0015, memo: '1234567890', memoType: 'id', label: 'Sent' })
  expect(svc.submitPayment).toHaveBeenLastCalledWith(expect.objectContaining({ memo: '1234567890', memoType: 'id', amount: '0.0015' }))
  expect(tx().amountCents).toBeCloseTo(0.15)
})
