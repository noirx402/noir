import { describe, it, expect } from 'vitest'
import { formatListAmount, formatFullAmount, txCounterparty, shortWhen } from '@/components/ui/format'

describe('list amounts', () => {
  it('always shows 2 decimals, never rounding up', () => {
    expect(formatListAmount('10.7533858')).toBe('10.75')
    expect(formatListAmount('10.9999999')).toBe('10.99')
    expect(formatListAmount(1.15)).toBe('1.15')
    expect(formatListAmount(9994)).toBe('9,994.00')
    expect(formatListAmount('922337203685.4775807')).toBe('922,337,203,685.47')
  })
  it('never shows a nonzero balance as 0.00', () => {
    expect(formatListAmount('0.0000001')).toBe('<0.01')
    expect(formatListAmount('0.0100000')).toBe('0.01')
    expect(formatListAmount(0)).toBe('0.00')
  })
  it('keeps full precision on the detail screen', () => {
    expect(formatFullAmount('10.7533858')).toBe('10.7533858')
    expect(formatFullAmount('922337203685.4775807')).toBe('922,337,203,685.4775807')
    expect(formatFullAmount('5.0000000')).toBe('5.00')
    expect(formatFullAmount(0.0000001)).toBe('0.0000001')
  })
})

describe('history row text', () => {
  it('splits the counterparty from the title', () => {
    expect(txCounterparty({ merchantName: 'Account funded · GAIH…ZNSR' })).toBe('GAIH…ZNSR')
    expect(txCounterparty({ merchantName: 'Tap Pay' })).toBe('')
  })
  it('shows a time today and a date otherwise', () => {
    const now = new Date(2026, 11, 22, 18, 0)
    expect(shortWhen(new Date(2026, 11, 22, 16, 5).toISOString(), now)).toMatch(/^4:05\sPM$/)
    expect(shortWhen(new Date(2026, 11, 20, 16, 5).toISOString(), now)).toBe('Dec 20')
    expect(shortWhen(new Date(2025, 11, 20, 16, 5).toISOString(), now)).toBe('Dec 20, 2025')
  })
})
