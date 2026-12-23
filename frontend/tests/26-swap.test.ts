import { describe, it, expect } from 'vitest'
import { toUnits, fromUnits, minReceive, rate, sameAsset, swapLabel, DEFAULT_SLIPPAGE_BPS, MAX_SLIPPAGE_BPS } from '@/domain/swap'

const USDC = { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' }

describe('swap amounts', () => {
  it('converts to and from 7-decimal units exactly', () => {
    expect(toUnits('1')).toBe(10_000_000n)
    expect(toUnits('0.0000001')).toBe(1n)
    expect(toUnits('21.7154979')).toBe(217154979n)
    expect(fromUnits(217154979n)).toBe('21.7154979')
    expect(fromUnits(10_000_000n)).toBe('1')
    expect(fromUnits(15_000_000n)).toBe('1.5')
  })
  it('refuses malformed amounts', () => {
    for (const bad of ['', '-1', '1e3', '1.12345678', 'abc', '1,5']) expect(() => toUnits(bad)).toThrow()
  })
})

describe('minReceive', () => {
  it('takes the slippage off the quote and rounds down', () => {
    expect(DEFAULT_SLIPPAGE_BPS).toBe(50)
    expect(minReceive('100')).toBe('99.5')
    expect(minReceive('21.7154979', 100)).toBe('21.4983429') // 21.7154979 × 0.99, floored
    expect(minReceive('1', 0)).toBe('1')
  })
  it('caps the tolerance and refuses dust', () => {
    expect(() => minReceive('10', MAX_SLIPPAGE_BPS + 1)).toThrow(/Slippage/)
    expect(() => minReceive('10', -1)).toThrow(/Slippage/)
    expect(() => minReceive('10', 12.5)).toThrow(/Slippage/)
    expect(() => minReceive('0.0000001', 50)).toThrow(/too small/)
  })
})

describe('swap helpers', () => {
  it('compares and labels assets', () => {
    expect(sameAsset('native', 'native')).toBe(true)
    expect(sameAsset('native', USDC)).toBe(false)
    expect(sameAsset(USDC, { ...USDC })).toBe(true)
    expect(sameAsset(USDC, { ...USDC, issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' })).toBe(false)
    expect(swapLabel('native')).toBe('XLM')
    expect(swapLabel(USDC)).toBe('USDC')
    expect(rate('10', '2.17')).toBeCloseTo(0.217)
    expect(rate('0', '1')).toBe(0)
  })
})

describe('swap receipt amount', () => {
  it('reads what a strict-send swap delivered from the result XDR', async () => {
    const sdk = await import('@stellar/stellar-sdk/axios')
    const { swapReceived } = await import('@/services/stellar-service')
    const { xdr } = sdk
    const kp = sdk.Keypair.random()
    const success = new xdr.PathPaymentStrictSendResultSuccess({
      offers: [],
      last: new xdr.SimplePaymentResult({ destination: xdr.PublicKey.publicKeyTypeEd25519(kp.rawPublicKey()), asset: xdr.Asset.assetTypeNative(), amount: xdr.Int64.fromString('106900000') }),
    })
    const opResult = xdr.OperationResult.opInner(
      xdr.OperationResultTr.pathPaymentStrictSend(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendSuccess(success)),
    )
    const result = new xdr.TransactionResult({
      feeCharged: xdr.Int64.fromString('100'),
      result: xdr.TransactionResultResult.txSuccess([opResult]),
      ext: new xdr.TransactionResultExt(0),
    })
    expect(swapReceived(result.toXDR('base64'))).toBe('10.6900000')
    expect(swapReceived(undefined)).toBeUndefined()
    expect(swapReceived('garbage')).toBeUndefined()
  })
})
