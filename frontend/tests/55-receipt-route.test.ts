// A receipt is kept in memory; the route carries its ID.
import { describe, expect, it, vi } from 'vitest'
import { openReceipt, receiptFromRoute, type ReceiptData } from '@/lib/receipt'

const receipt = (over: Partial<ReceiptData> = {}): ReceiptData => ({
  title: 'Tap payment received', amountCents: 1250.05, assetCode: 'USDC', direction: 'in', status: 'pending', createdAt: '2026-12-01T10:00:00.000Z',
  counterpartyLabel: 'From', counterparty: 'GABC', hash: 'ab'.repeat(32), note: 'Paid by Card', ...over,
})
function open(r: ReceiptData, how?: 'push' | 'replace') {
  const router = { push: vi.fn(), replace: vi.fn() }
  openReceipt(router as never, r, how)
  const [call] = [...router.push.mock.calls, ...router.replace.mock.calls]
  return { router, target: call[0] as { pathname: string; params: Record<string, string> } }
}

describe('receipt route', () => {
  it('carries a random ID', () => {
    const { target } = open(receipt())
    expect(target.pathname).toBe('/receipt')
    expect(Object.keys(target.params)).toEqual(['id'])
    expect(target.params.id).toMatch(/^[0-9a-f]{32}$/)
    expect(open(receipt()).target.params.id).not.toBe(target.params.id)
  })
  it('replaces the screen, or pushes when asked, as before', () => {
    expect(open(receipt()).router.replace).toHaveBeenCalledOnce()
    expect(open(receipt(), 'push').router.push).toHaveBeenCalledOnce()
  })
  it('shows everything the screen was given, every time it is drawn', () => {
    for (const r of [receipt(), receipt({ status: 'failed', direction: 'out', counterparty: undefined, counterpartyLabel: undefined, hash: undefined, note: undefined })]) {
      const { params } = open(r).target
      expect(receiptFromRoute(params)).toEqual(r)
      expect(receiptFromRoute(params)).toEqual(r)
    }
  })
  it('has a receipt only for an ID in memory', () => {
    const fields = { title: 'x', amountCents: '1' }
    expect(receiptFromRoute(fields)).toBeNull()
    expect(receiptFromRoute({ ...fields, id: '00' })).toBeNull()
    expect(receiptFromRoute({})).toBeNull()
  })
  it('keeps the shown receipt while later ones are opened, and a bounded number of them', () => {
    const first = open(receipt({ title: 'First' })).target.params
    for (let i = 0; i < 10; i++) open(receipt())
    expect(receiptFromRoute(first)?.title).toBe('First')
    for (let i = 0; i < 100; i++) open(receipt())
    expect(receiptFromRoute(first)).toBeNull()
  })
})
