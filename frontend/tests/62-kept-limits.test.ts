// A limit left on "Keep" is saved again as the exact amount on Stellar, and shown with all its decimals.
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'
import { CARD_LIMITS, limitsToSave, type OnChainAgentPolicy } from '@/domain/x402'
import { formatLimit } from '@/lib/txFormat'

const onChain = (max: bigint, daily: bigint): OnChainAgentPolicy =>
  ({ agent: 'G', asset: 'C', maxAmountStroops: max, dailyCapStroops: daily, expiresAt: 0n, periodSecs: 86_400 })
const save = (policy: OnChainAgentPolicy | null, o: Partial<Parameters<typeof limitsToSave>[0]> = {}) => {
  const p = limitsToSave({ policy, perChoice: 'keep', dailyChoice: 'keep', switching: false, defaults: CARD_LIMITS.USDC, ...o })
  return [p.maxAmountStroops, p.dailyCapStroops, p.expiresAt]
}

describe('limits left on "Keep"', () => {
  it.each([
    [50_000n, 0n], [50_000n, 5_000_000_000n], [1n, 99_999n], [12_345_678n, 98_765_432_1n], [1_000_000_000n, 5_000_000_000n], [0n, 0n],
    [12_345_678_901_234_567n, 0n],
  ])('stay %s per payment and %s a day', (max, daily) => {
    expect(save(onChain(max, daily))).toEqual([max, daily, 0n])
  })

  it('keeps the one that wasn’t changed', () => {
    expect(save(onChain(50_000n, 12_345_678n), { dailyChoice: '500' })).toEqual([50_000n, 5_000_000_000n, 0n])
    expect(save(onChain(50_000n, 1_012_345_678n), { perChoice: '25' })).toEqual([250_000_000n, 1_012_345_678n, 0n])
  })

  it('still lowers a per-payment limit to a smaller daily one', () => {
    expect(save(onChain(12_345_678n, 5_000_000_000n), { dailyChoice: '1' })).toEqual([10_000_000n, 10_000_000n, 0n])
    expect(save(onChain(0n, 12_345_678n))).toEqual([12_345_678n, 12_345_678n, 0n])
  })

  it('starts a new token on its defaults, and leaves a frozen card’s choices as they were', () => {
    expect(save(onChain(50_000n, 50_000n), { switching: true })).toEqual([1_000_000_000n, 5_000_000_000n, 0n])
    expect(save(null)).toEqual([1_000_000_000n, 0n, 0n])
  })
})

describe('limits on screen', () => {
  it.each([
    [0n, '0.00'], [50_000n, '0.005'], [1n, '0.0000001'], [12_340_000n, '1.234'], [5_000_000n, '0.50'], [12_345_600_000_000n, '1,234,560.00'], [12_345_678_901n, '1,234.5678901'],
  ])('%s reads %s', (v, text) => { expect(formatLimit(v)).toBe(text) })

  it('are never cut to two decimals by the card screen', () => {
    const src = readFileSync(resolve(__dirname, '../src/screens/AgentDetailScreen.tsx'), 'utf8')
    expect(src).not.toMatch(/(xlmOf\(|Number\()\(?(policy\??|next)\.(maxAmount|dailyCap)Stroops/)
  })
})
