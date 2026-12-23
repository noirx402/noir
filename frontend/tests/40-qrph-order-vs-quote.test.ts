import { describe, it, expect } from 'vitest'
import { checkOrderAgainstQuote, type QrPhOrder, type QrPhQuote } from '@/services/qrphPay'

const quote = { quoteId: 'q1', fiatAmount: 150, fiatCurrency: 'PHP', settlementAmount: '2.703125', settlementCurrency: 'USDC', exchangeRate: '55.49', expiresAt: '' } as QrPhQuote
const order = (x: Partial<QrPhOrder> = {}) => ({ orderId: 'o1', status: 0, statusLabel: '', depositAddress: 'G', encodedTransaction: '', expiresAt: '', settlementAmount: '2.7031250', settlementCurrency: 'USDC', ...x }) as QrPhOrder

describe('a Gaian order must match the quote the user confirmed', () => {
  it('accepts the same amount, written differently', () => {
    expect(() => checkOrderAgainstQuote(order(), quote, 'USDC')).not.toThrow()
  })
  it('refuses an order for more USDC than the quote', () => {
    expect(() => checkOrderAgainstQuote(order({ settlementAmount: '27.03125' }), quote, 'USDC')).toThrow(/not the 2\.703125 USDC you confirmed/)
  })
  it('refuses an XLM order without a limit, or above the confirmed limit', () => {
    expect(() => checkOrderAgainstQuote(order(), quote, 'XLM', '20')).toThrow(/no XLM limit/)
    expect(() => checkOrderAgainstQuote(order({ sendMax: '200' }), quote, 'XLM', '20')).toThrow(/more than the 20 XLM/)
    expect(() => checkOrderAgainstQuote(order({ sendMax: '19.5' }), quote, 'XLM')).toThrow(/no XLM limit was confirmed/)
    expect(() => checkOrderAgainstQuote(order({ sendMax: '19.5' }), quote, 'XLM', '20')).not.toThrow()
  })
})
