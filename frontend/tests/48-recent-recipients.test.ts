import { describe, it, expect } from 'vitest'
import { recentRecipients } from '../src/lib/txFormat'
import type { Transaction } from '../src/types'

const A = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
const B = 'GATTMQEODSDX3IA6LQ3GBQTSBJOFMDDVHKRSA5KLXNNWOOJ2XY3U7WGX'
const ME = 'GC6SSFBT4LY33OSJ7R64DOOLSVVWKCAEQCG526BANQV6NGI4ODNF72UG'

const tx = (o: Partial<Transaction>): Transaction => ({
  id: Math.random().toString(), stellarTxHash: null, merchantId: A, merchantName: 'Sent', userId: ME, deviceId: '',
  amountCents: 500, assetCode: 'XLM', status: 'confirmed', errorMessage: null, createdAt: '2026-12-22T10:00:00Z', direction: 'out', ...o,
})

describe('recentRecipients', () => {
  it('lists each person once, newest first, with the last amount', () => {
    const r = recentRecipients([
      tx({ merchantId: A, createdAt: '2026-12-20T10:00:00Z', amountCents: 100 }),
      tx({ merchantId: B, createdAt: '2026-12-21T10:00:00Z' }),
      tx({ merchantId: A, createdAt: '2026-12-22T10:00:00Z', amountCents: 200, assetCode: 'USDC' }),
    ], ME)
    expect(r.map((x) => x.address)).toEqual([A, B])
    expect(r[0].lastAmount).toBe('2.00 USDC')
  })

  it('skips incoming, swaps, failed, contracts and own address', () => {
    const r = recentRecipients([
      tx({ direction: 'in' }),
      tx({ swapFrom: { amountCents: 1, assetCode: 'XLM' } }),
      tx({ status: 'failed' }),
      tx({ merchantId: 'CDGWVPYSBTTXPDLX667MGNVQGNEZHHLUKTLOIXWWOBOT5TUOFAMARH5S', merchantName: 'Contract payment · CDGW…RH5S' }),
      tx({ merchantId: ME }),
    ], ME)
    expect(r).toEqual([])
  })

  it('lists a smart wallet (C...) paid with Send, never a contract call', () => {
    const C = 'CBL6535TKW3GAH7Z2PSBGJTBIJLPSNJ3ZEIWW4EZZ77YODTZKTR5NWQH'
    const r = recentRecipients([
      tx({ merchantId: C, merchantName: 'Sent · CBL6…NWQH' }),
      tx({ merchantId: 'CDGWVPYSBTTXPDLX667MGNVQGNEZHHLUKTLOIXWWOBOT5TUOFAMARH5S', merchantName: 'Contract payment · CDGW…RH5S' }),
    ], ME)
    expect(r.map((x) => x.address)).toEqual([C])
  })

  it('stops at the limit', () => {
    const many = Array.from({ length: 6 }, (_, i) => tx({ merchantId: `G${String(i).repeat(55).slice(0, 55).replace(/[0-9]/g, (d) => 'ABCDEFGHIJ'[+d])}` }))
    expect(recentRecipients(many, ME, 3)).toHaveLength(3)
  })
})

describe('recentRecipients amounts', () => {
  it('keeps the decimals of a tiny payment', () => {
    expect(recentRecipients([tx({ amountCents: 0.15 })], ME)[0].lastAmount).toBe('0.0015 XLM')
  })
})
