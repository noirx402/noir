import { describe, it, expect } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { buildPaymentRequestUri, parsePaymentQr, readPaymentQr, NOT_A_PAYMENT_QR } from '@/lib/paymentQr'

const G = Keypair.random().publicKey()

describe('payment request QR', () => {
  it('builds a SEP-0007 pay URI with the amount', () => {
    expect(buildPaymentRequestUri({ destination: G, amount: '10.50' })).toBe(`web+stellar:pay?destination=${G}&amount=10.5`)
  })

  it('omits the amount when none is requested', () => {
    expect(buildPaymentRequestUri({ destination: G })).toBe(`web+stellar:pay?destination=${G}`)
  })

  it('round-trips destination, amount and memo', () => {
    const uri = buildPaymentRequestUri({ destination: G, amount: '25', memo: 'Coffee' })
    expect(parsePaymentQr(uri)).toEqual({ destination: G, amount: '25', memo: 'Coffee' })
  })

  it('reads a bare address and the legacy G…?asset=XLM form', () => {
    expect(parsePaymentQr(G)).toEqual({ destination: G })
    expect(parsePaymentQr(`${G}?asset=XLM`)).toEqual({ destination: G })
  })

  it('rejects junk, bad addresses and non-XLM requests', () => {
    expect(parsePaymentQr('hello')).toBeNull()
    expect(parsePaymentQr('web+stellar:pay?destination=GBAD')).toBeNull()
    // A token code without its issuer is ambiguous.
    expect(parsePaymentQr(`web+stellar:pay?destination=${G}&asset_code=USDC`)).toBeNull()
  })

  it('refuses a malformed amount instead of sending 0', () => {
    expect(parsePaymentQr(`web+stellar:pay?destination=${G}&amount=abc`)).toBeNull()
    expect(parsePaymentQr(`web+stellar:pay?destination=${G}&amount=0`)).toBeNull()
    expect(readPaymentQr('not a stellar code')).toEqual({ error: NOT_A_PAYMENT_QR })
  })
})

describe('payment request memos (exchange deposits)', () => {
  const hashBytes = Uint8Array.from({ length: 32 }, (_, i) => i + 1)
  const hashB64 = Buffer.from(hashBytes).toString('base64')
  const hashHex = Buffer.from(hashBytes).toString('hex')

  it('carries a MEMO_ID through', () => {
    expect(parsePaymentQr(`web+stellar:pay?destination=${G}&amount=5&memo=1234567890&memo_type=MEMO_ID`))
      .toEqual({ destination: G, amount: '5', memo: '1234567890', memoType: 'id' })
  })

  it('carries MEMO_HASH and MEMO_RETURN (base64 in the URI) as hex', () => {
    expect(parsePaymentQr(`web+stellar:pay?destination=${G}&memo=${encodeURIComponent(hashB64)}&memo_type=MEMO_HASH`))
      .toEqual({ destination: G, memo: hashHex, memoType: 'hash' })
    expect(parsePaymentQr(`web+stellar:pay?destination=${G}&memo=${encodeURIComponent(hashB64)}&memo_type=MEMO_RETURN`))
      .toEqual({ destination: G, memo: hashHex, memoType: 'return' })
  })

  it('refuses a memo it cannot carry instead of dropping it', () => {
    const bad = [
      `web+stellar:pay?destination=${G}&memo=abc&memo_type=MEMO_ID`,
      `web+stellar:pay?destination=${G}&memo=18446744073709551616&memo_type=MEMO_ID`,
      `web+stellar:pay?destination=${G}&memo=${encodeURIComponent(Buffer.from('short').toString('base64'))}&memo_type=MEMO_HASH`,
      `web+stellar:pay?destination=${G}&memo=x&memo_type=MEMO_SOMETHING`,
      `web+stellar:pay?destination=${G}&memo=${'a'.repeat(40)}&memo_type=MEMO_TEXT`,
    ]
    for (const uri of bad) {
      const r = readPaymentQr(uri)
      expect('error' in r, uri).toBe(true)
    }
  })

  it('round-trips a memo ID', () => {
    const uri = buildPaymentRequestUri({ destination: G, amount: '1', memo: '42', memoType: 'id' })
    expect(parsePaymentQr(uri)).toEqual({ destination: G, amount: '1', memo: '42', memoType: 'id' })
  })

  it('puts the memo on the signed transaction', async () => {
    const { buildMemo } = await import('@/services/stellar-service')
    expect(buildMemo('1234567890', 'id')!.type).toBe('id')
    expect(buildMemo('1234567890', 'id')!.value).toBe('1234567890')
    expect(buildMemo(hashHex, 'hash')!.type).toBe('hash')
    expect(Buffer.from(buildMemo(hashHex, 'hash')!.value as any).toString('hex')).toBe(hashHex)
    expect(buildMemo(hashHex, 'return')!.type).toBe('return')
    expect(buildMemo('hi')!.type).toBe('text')
    expect(buildMemo('')).toBeUndefined()
    expect(() => buildMemo('nope', 'id')).toThrow()
    expect(() => buildMemo('abcd', 'hash')).toThrow()
  })
})

describe('payment request network', () => {
  const TESTNET = 'Test SDF Network ; September 2015'
  const PUBLIC = 'Public Global Stellar Network ; September 2015'

  it('refuses a request for another network', () => {
    const mainnetQr = `web+stellar:pay?destination=${G}&amount=1&network_passphrase=${encodeURIComponent(PUBLIC)}`
    const r = readPaymentQr(mainnetQr, { networkPassphrase: TESTNET })
    expect('error' in r && r.error).toMatch(/Mainnet.*Testnet/)
    const testnetQr = `web+stellar:pay?destination=${G}&network_passphrase=${encodeURIComponent(TESTNET)}`
    expect('error' in readPaymentQr(testnetQr, { networkPassphrase: PUBLIC })).toBe(true)
  })

  it('accepts a request for the same network', () => {
    const testnetQr = `web+stellar:pay?destination=${G}&network_passphrase=${encodeURIComponent(TESTNET)}`
    expect(readPaymentQr(testnetQr, { networkPassphrase: TESTNET })).toEqual({ request: { destination: G, networkPassphrase: TESTNET } })
  })

  it('names the network in Noir’s own Testnet requests, and not for the public network', () => {
    const uri = buildPaymentRequestUri({ destination: G, networkPassphrase: TESTNET })
    expect(uri).toContain('network_passphrase=')
    expect('error' in readPaymentQr(uri, { networkPassphrase: PUBLIC })).toBe(true)
    expect(buildPaymentRequestUri({ destination: G, networkPassphrase: PUBLIC })).toBe(`web+stellar:pay?destination=${G}`)
  })
})

describe('resolveCardRecipient', () => {
  it('pays another wallet’s card owner, and refuses your own and unlinked cards', async () => {
    const { vi } = await import('vitest')
    const { x402 } = await import('@/domain/x402')
    const { resolveCardRecipient } = await import('@/lib/cardTap')
    const me = Keypair.random().publicKey()
    const owner = Keypair.random().publicKey()
    const agent = Keypair.random().publicKey()
    const devices = [{ deviceUidHash: 'aa', agentPublicKey: agent, label: 'Black card' }]

    await expect(resolveCardRecipient('aa', devices, me)).rejects.toThrow(/your own card.*Top up/)

    const spy = vi.spyOn(x402, 'getDeviceOwnership')
    spy.mockResolvedValueOnce({ status: 'other', owner, agent, createdAt: null, active: true })
    await expect(resolveCardRecipient('bb', devices, me)).resolves.toEqual({ address: owner, label: 'Card owner' })

    spy.mockResolvedValueOnce({ status: 'free' })
    await expect(resolveCardRecipient('cc', devices, me)).rejects.toThrow(/isn’t linked/)

    spy.mockResolvedValueOnce({ status: 'mine', owner: me, agent, createdAt: null, active: true })
    await expect(resolveCardRecipient('dd', devices, me)).rejects.toThrow(/your own card/)
    spy.mockRestore()
  })

  it('round-trips a token request (asset_code + asset_issuer)', () => {
    const uri = buildPaymentRequestUri({ destination: G, amount: '3.5', asset: { code: 'USDC', issuer: G } })
    expect(uri).toContain('asset_code=USDC')
    expect(parsePaymentQr(uri)).toEqual({ destination: G, amount: '3.5', asset: { code: 'USDC', issuer: G } })
  })
})
