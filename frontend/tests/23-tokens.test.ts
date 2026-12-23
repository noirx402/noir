import { describe, it, expect } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { validateAsset, assetId, parseAssetId, knownAsset, canRemoveTrustline, issuerLabel, KNOWN_ASSETS } from '@/domain/assets'
import { balanceOf } from '@/services/stellar-service'

const ISSUER = Keypair.random().publicKey()

describe('token helpers', () => {
  it('normalises and validates code + issuer', () => {
    expect(validateAsset(' usdc ', ISSUER.toLowerCase())).toEqual({ code: 'USDC', issuer: ISSUER })
    expect(() => validateAsset('', ISSUER)).toThrow(/1 to 12/)
    expect(() => validateAsset('THIRTEENCHARS', ISSUER)).toThrow(/1 to 12/)
    expect(() => validateAsset('US-D', ISSUER)).toThrow(/1 to 12/)
    expect(() => validateAsset('XLM', ISSUER)).toThrow(/no adding/)
    expect(() => validateAsset('USDC', 'GBAD')).toThrow(/issuer/)
  })

  it('round-trips asset ids', () => {
    expect(assetId('native')).toBe('native')
    expect(parseAssetId(assetId({ code: 'EURC', issuer: ISSUER }))).toEqual({ code: 'EURC', issuer: ISSUER })
    expect(parseAssetId('XLM')).toBe('native')
    expect(() => parseAssetId('USDC')).toThrow()
  })

  it('knows testnet USDC only by its real issuer', () => {
    const usdc = KNOWN_ASSETS.testnet[0]
    expect(knownAsset('testnet', usdc)?.code).toBe('USDC')
    expect(knownAsset('testnet', { code: 'USDC', issuer: ISSUER })).toBeUndefined()
    expect(knownAsset('mainnet', usdc)).toBeUndefined()
  })

  it('allows removing a trustline only when empty with no open offers', () => {
    expect(canRemoveTrustline({ balance: '0.0000000' })).toBe(true)
    expect(canRemoveTrustline({ balance: '0.0000001' })).toBe(false)
    expect(canRemoveTrustline({ balance: '0.0000000', sellingLiabilities: '1.0000000' })).toBe(false)
    expect(canRemoveTrustline({ balance: '0.0000000', buyingLiabilities: '2.0000000' })).toBe(false)
  })

  it('labels an issuer by home domain, else a short address', () => {
    expect(issuerLabel(ISSUER, 'circle.com')).toBe('circle.com')
    expect(issuerLabel(ISSUER, null)).toBe(`${ISSUER.slice(0, 4)}…${ISSUER.slice(-4)}`)
  })
})

describe('balanceOf (Horizon account → balances)', () => {
  it('reads XLM, subentries and every trustline', () => {
    const b = balanceOf({
      subentry_count: 2,
      balances: [
        { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER, balance: '12.5000000', limit: '922337203685.4775807', buying_liabilities: '0.0000000', selling_liabilities: '1.0000000', is_authorized: true },
        { asset_type: 'credit_alphanum12', asset_code: 'LONGTOKEN', asset_issuer: ISSUER, balance: '0.0000000', limit: '100.0000000', is_authorized: false },
        { asset_type: 'liquidity_pool_shares', liquidity_pool_id: 'abc', balance: '1.0000000' },
        { asset_type: 'native', balance: '101.2500000' },
      ],
    })
    expect(b.xlm).toBe(101.25)
    expect(b.subentryCount).toBe(2)
    expect(b.tokens).toEqual([
      { code: 'USDC', issuer: ISSUER, balance: '12.5000000', limit: '922337203685.4775807', buyingLiabilities: '0.0000000', sellingLiabilities: '1.0000000', authorized: true },
      { code: 'LONGTOKEN', issuer: ISSUER, balance: '0.0000000', limit: '100.0000000', buyingLiabilities: undefined, sellingLiabilities: undefined, authorized: false },
    ])
  })

  it('handles an account with only XLM', () => {
    expect(balanceOf({ balances: [{ asset_type: 'native', balance: '5' }] })).toEqual({ xlm: 5, subentryCount: 0, tokens: [] })
  })
})
