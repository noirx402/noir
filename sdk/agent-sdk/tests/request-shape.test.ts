import { describe, expect, it } from 'vitest'
import { Keypair, Networks } from '@stellar/stellar-sdk'
import {
  createPaymentRequest, paymentRequestBytes, signPaymentRequest, verifyPaymentRequest, type NoirPaymentRequest,
} from '../src/index.js'

const kp = Keypair.random()
const NOW = 1_800_000_000_000
const asset = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const base = createPaymentRequest({
  network: Networks.TESTNET, deviceHash: 'ab'.repeat(32), merchant: kp.publicKey(), asset, amount: 30_000_000n, label: 'Kape', now: NOW,
})
/** Verifies `base` with some fields replaced, signed over exactly those fields. */
const verify = (over: Record<string, unknown>) => {
  const request = { ...base, ...over } as NoirPaymentRequest
  const signature = kp.sign(Buffer.from(paymentRequestBytes(request))).toString('base64')
  return verifyPaymentRequest({ request, signature }, { networkPassphrase: Networks.TESTNET, now: NOW })
}

describe('payment request field types', () => {
  it.each([
    ['nonce as a list', { nonce: [base.nonce] }],
    ['nonce as a nested list', { nonce: [[base.nonce]] }],
    ['nonce as an object', { nonce: { toString: () => base.nonce } }],
    ['deviceHash as a list', { deviceHash: [base.deviceHash] }],
    ['deviceHash as an object', { deviceHash: { toString: () => base.deviceHash } }],
    ['amount as a list', { amount: [base.amount] }],
    ['amount as a list with a number', { amount: [30_000_000] }],
    ['amount as an object', { amount: { toString: () => base.amount } }],
    ['sun.picc as a list', { sun: { picc: ['ab'.repeat(16)], cmac: 'cd'.repeat(8) } }],
    ['sun.cmac as a list', { sun: { picc: 'ab'.repeat(16), cmac: ['cd'.repeat(8)] } }],
    ['sun as null', { sun: null }],
  ])('is invalid with %s', (_n, over) => {
    expect(verify(over)).toEqual({ ok: false, reason: 'invalid' })
  })

  it.each([['a string', '30000000'], ['a number', 30_000_000], ['a bigint', 30_000_000n]])('accepts amount as %s', (_n, amount) => {
    expect(verify({ amount })).toEqual({ ok: true })
  })

  it.each([['zero', '0'], ['a sign', '-5'], ['a fraction', 1.5], ['an exponent', 1e21], ['nothing', undefined], ['null', null]])(
    'still refuses an amount with %s', (_n, amount) => {
      expect(verify({ amount })).toEqual({ ok: false, reason: 'invalid' })
    })

  it('accepts a request with a tap proof, or without one', () => {
    expect(verify({ sun: { picc: 'ab'.repeat(16), cmac: 'cd'.repeat(8) } })).toEqual({ ok: true })
    expect(verify({ sun: undefined })).toEqual({ ok: true })
    expect(verify({})).toEqual({ ok: true })
  })

  it('accepts what signPaymentRequest returns, also after JSON', () => {
    const signed = signPaymentRequest(base, kp.secret())
    for (const s of [signed, JSON.parse(JSON.stringify(signed))]) {
      expect(verifyPaymentRequest(s, { networkPassphrase: Networks.TESTNET, now: NOW })).toEqual({ ok: true })
    }
  })
})
