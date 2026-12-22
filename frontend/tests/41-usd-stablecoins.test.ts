import { describe, it, expect } from 'vitest'
import { KNOWN_ASSETS, usdStablecoins, isUsdStablecoin, knownAsset } from '@/domain/assets'

describe('verified US-dollar stablecoins', () => {
  it('mainnet: USDC first, then USDT0, PYUSD and USDGLO; EURC is not a dollar', () => {
    expect(usdStablecoins('mainnet').map((a) => a.code)).toEqual(['USDC', 'USDT0', 'PYUSD', 'USDGLO'])
    expect(isUsdStablecoin('mainnet', { code: 'EURC', issuer: KNOWN_ASSETS.mainnet[1].issuer })).toBe(false)
  })
  it('testnet: only Circle USDC (no issuer publishes a testnet USDT0/PYUSD)', () => {
    expect(usdStablecoins('testnet').map((a) => a.code)).toEqual(['USDC'])
  })
  it('matches by code AND issuer: a lookalike issuer or a plain "USDT" is not Tether', () => {
    const real = usdStablecoins('mainnet').find((a) => a.code === 'USDT0')!
    expect(isUsdStablecoin('mainnet', { code: 'USDT0', issuer: real.issuer })).toBe(true)
    expect(isUsdStablecoin('mainnet', { code: 'USDT0', issuer: 'GB5V6ANKDQJS3DLNUJRMVJNHV7SGLVDXHUH7Z6P3TWKMHZOKCAAJ7USD' })).toBe(false)
    expect(isUsdStablecoin('mainnet', { code: 'USDT', issuer: real.issuer })).toBe(false)
    expect(knownAsset('mainnet', { code: 'USDT', issuer: real.issuer })).toBeUndefined()
    expect(isUsdStablecoin('mainnet', 'native')).toBe(false)
  })
})
