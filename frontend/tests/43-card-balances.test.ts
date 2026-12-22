import { describe, it, expect, vi } from 'vitest'
vi.mock('@/domain/x402', () => ({ x402: {}, tokenLabel: (t: string) => t }))
import { cardTotalCents, cardTotalsByUnit, formatCardTotals } from '@/lib/cardBalances'

describe('card balances keep currencies apart', () => {
  const usdc = { agentCents: 500, tapCents: 12_000, unit: 'USDC' }
  const xlm = { agentCents: 500, tapCents: 1_000, unit: 'XLM' }
  it("a USDC card shows only its USDC; the agent wallet's fee XLM is not added", () => {
    expect(cardTotalCents(usdc)).toBe(12_000)
    expect(cardTotalCents(xlm)).toBe(1_500)
  })
  it('unknown token or unread balance is "not loaded", never a number', () => {
    expect(cardTotalCents({ agentCents: 500, tapCents: 100, unit: null })).toBeNull()
    expect(cardTotalCents({ agentCents: 500, tapCents: null, unit: 'USDC' })).toBeNull()
    expect(cardTotalCents(undefined)).toBeNull()
  })
  it('totals are per token, largest first', () => {
    const t = cardTotalsByUnit([usdc, xlm, usdc, null])
    expect(t).toEqual([{ unit: 'USDC', cents: 24_000 }, { unit: 'XLM', cents: 1_500 }])
    expect(formatCardTotals(t)).toBe('240.00 USDC + 15.00 XLM')
    expect(cardTotalsByUnit([{ agentCents: 0, tapCents: 0, unit: 'USDC' }])).toEqual([{ unit: 'USDC', cents: 0 }])
    expect(formatCardTotals([])).toBe('—')
  })
})
